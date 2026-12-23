import { ensureEinkFonts } from "./fonts.js";
import {
  EINK_FRAME_BYTES,
  EINK_HEIGHT,
  EINK_WIDTH,
  rasterizeSvg,
  svgDocument,
  textElement
} from "./render.js";
import {
  BODY,
  clean,
  layoutTextPage,
  measure,
  truncateWithEllipsis,
  wrapText
} from "./text-layout.js";

export const EINK_LEARNING_LAYOUT_VERSION = "eink-learning-v3";

const HEADER = Object.freeze({ leftX: 24, rightX: 776, baseline: 42 });
const DIVIDER_Y = 64;
const FOOTER_BASELINE = 464;
const HEADER_GAP = 24;
const HEADER_LEFT_SIZE = 26;
const HEADER_RIGHT_SIZE = 24;
const FOOTER_SIZE = 18;
const DICTATION_CUE = Object.freeze({
  size: 56,
  lineHeight: 72,
  maxLines: 3,
  maxWidth: 704,
  centerY: 270
});
const DICTATION_ANSWERS = Object.freeze({
  maxItems: 24,
  rowsPerColumn: 12,
  size: 27,
  firstBaseline: 98,
  rowHeight: 33,
  maxWidth: 318
});

export class EinkLearningPageError extends Error {
  constructor(
    message,
    { status = 422, code = "LEARNING_PAGE_UNRENDERABLE" } = {}
  ) {
    super(message);
    this.name = "EinkLearningPageError";
    this.status = status;
    this.code = code;
  }
}

function headerElements(model) {
  const leftText = clean(model.headerLeft) || "学习";
  const rightText = clean(model.headerRight);
  const elements = [
    textElement({
      x: HEADER.leftX,
      y: HEADER.baseline,
      text: truncateWithEllipsis(leftText, 500, HEADER_LEFT_SIZE),
      size: HEADER_LEFT_SIZE,
      weight: 700
    })
  ];
  if (!rightText) return elements;

  const rightWidth = Math.min(220, measure(rightText, HEADER_RIGHT_SIZE, 700));
  const leftWidth = measure(leftText, HEADER_LEFT_SIZE, 700);
  const available = Math.max(
    0,
    HEADER.rightX -
      (HEADER.leftX + Math.min(leftWidth, 500)) -
      HEADER_GAP
  );
  if (available < 24) return elements;
  elements.push(
    textElement({
      x: HEADER.rightX,
      y: HEADER.baseline,
      text: truncateWithEllipsis(
        rightText,
        Math.min(available, rightWidth),
        HEADER_RIGHT_SIZE
      ),
      size: HEADER_RIGHT_SIZE,
      anchor: "end"
    })
  );
  return elements;
}

function dictationCueElements(model) {
  const lines = wrapText(
    clean(model.body),
    DICTATION_CUE.maxWidth,
    DICTATION_CUE.size
  );
  if (lines.length > DICTATION_CUE.maxLines) {
    throw new EinkLearningPageError("听写提示超过固定字号的三行上限", {
      code: "LEARNING_PAGE_TEXT_TOO_LONG"
    });
  }
  const middleBaseline = DICTATION_CUE.centerY + DICTATION_CUE.size * 0.35;
  const firstBaseline =
    middleBaseline - ((lines.length - 1) * DICTATION_CUE.lineHeight) / 2;
  return lines.map((line, index) =>
    textElement({
      x: EINK_WIDTH / 2,
      y: Math.round(firstBaseline + index * DICTATION_CUE.lineHeight),
      text: line,
      size: DICTATION_CUE.size,
      weight: 700,
      anchor: "middle"
    })
  );
}

function dictationAnswerElements(model) {
  const answers = Array.isArray(model.answers)
    ? model.answers.map(clean).filter(Boolean)
    : [];
  if (
    answers.length === 0 ||
    answers.length > DICTATION_ANSWERS.maxItems
  ) {
    throw new EinkLearningPageError("听写核对页必须包含 1～24 项答案", {
      code: "LEARNING_PAGE_TEXT_TOO_LONG"
    });
  }
  return [
    '<rect x="404" y="82" width="1" height="382"/>',
    ...answers.map((answer, index) => {
      if (
        measure(answer, DICTATION_ANSWERS.size, 700) >
        DICTATION_ANSWERS.maxWidth
      ) {
        throw new EinkLearningPageError("听写答案超出单栏可读宽度", {
          code: "LEARNING_PAGE_TEXT_TOO_LONG"
        });
      }
      const column = Math.floor(index / DICTATION_ANSWERS.rowsPerColumn);
      const row = index % DICTATION_ANSWERS.rowsPerColumn;
      const start = column === 0 ? 28 : 426;
      const y =
        DICTATION_ANSWERS.firstBaseline +
        row * DICTATION_ANSWERS.rowHeight;
      return [
        textElement({
          x: start,
          y,
          text: `${index + 1}.`,
          size: 18
        }),
        textElement({
          x: column === 0 ? 60 : 458,
          y,
          text: answer,
          size: DICTATION_ANSWERS.size,
          weight: 700
        })
      ];
    }).flat()
  ];
}

export function buildLearningPageSvg(model) {
  const variant = String(model.variant || "").trim();
  let body;
  let footerText = "";
  if (variant === "dictation_cue") {
    body = dictationCueElements(model);
  } else if (variant === "dictation_answers") {
    body = dictationAnswerElements(model);
  } else {
    const bodyText = clean(model.body);
    if (!bodyText) {
      throw new EinkLearningPageError("学习页面没有可显示的安全内容");
    }
    const layout = layoutTextPage(bodyText, {
      width: BODY.width,
      height: BODY.height
    });
    if (!layout.fits) {
      throw new EinkLearningPageError("内容超出墨水屏单页可读范围", {
        code: "LEARNING_PAGE_TEXT_TOO_LONG"
      });
    }

    const firstBaseline = BODY.y + layout.fontSize * 1.05;
    body = layout.lines.map((line, lineIndex) =>
      textElement({
        x: BODY.x,
        y: firstBaseline + lineIndex * layout.lineHeight,
        text: line,
        size: layout.fontSize
      })
    );
    footerText = truncateWithEllipsis(
      clean(model.footer) || "按设备语音提示继续学习",
      BODY.width,
      FOOTER_SIZE
    );
  }
  const elements = [
    `<rect width="${EINK_WIDTH}" height="${EINK_HEIGHT}" fill="white"/>`,
    ...headerElements(model),
    `<rect x="0" y="${DIVIDER_Y}" width="${EINK_WIDTH}" height="2" fill="black"/>`,
    ...body
  ];
  if (footerText) {
    elements.push(textElement({
      x: BODY.x,
      y: FOOTER_BASELINE,
      text: footerText,
      size: FOOTER_SIZE
    }));
  }
  return svgDocument(elements);
}

export async function renderEinkLearningPage(model) {
  ensureEinkFonts();
  const rendered = await rasterizeSvg(buildLearningPageSvg(model));
  if (rendered.frame.length !== EINK_FRAME_BYTES) {
    throw new EinkLearningPageError("学习页面帧长度错误", {
      status: 500,
      code: "LEARNING_PAGE_FRAME_INVALID"
    });
  }
  return {
    ...rendered,
    layoutVersion: EINK_LEARNING_LAYOUT_VERSION
  };
}
