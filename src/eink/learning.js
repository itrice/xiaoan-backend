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
import {
  DICTATION_ANSWER_LAYOUT,
  chooseDictationAnswerLayout,
  dictationAnswerFits
} from "./dictation-layout.js";
import { normalizeTextScale } from "./text-layout.js";

export const EINK_LEARNING_LAYOUT_VERSION = "eink-learning-v3";

const HEADER = Object.freeze({ leftX: 24, rightX: 776, baseline: 42 });
const DIVIDER_Y = 64;
const FOOTER_BASELINE = 464;
const HEADER_GAP = 24;
const HEADER_LEFT_SIZE = 26;
const HEADER_RIGHT_SIZE = 24;
const FOOTER_SIZE = 18;
const DICTATION_CUE = Object.freeze({
  maxLines: 3,
  maxWidth: 704,
  centerY: 270
});
const DICTATION_CUE_SIZES = Object.freeze({
  xsmall: Object.freeze([40]),
  small: Object.freeze([48]),
  default: Object.freeze([56]),
  large: Object.freeze([64, 60, 56]),
  xlarge: Object.freeze([72, 68, 64, 60, 56])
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

function dictationCueElements(model, textScale) {
  const body = clean(model.body);
  let lines = [];
  let size = 56;
  for (const candidate of DICTATION_CUE_SIZES[textScale]) {
    const candidateLines = wrapText(body, DICTATION_CUE.maxWidth, candidate);
    if (candidateLines.length <= DICTATION_CUE.maxLines) {
      lines = candidateLines;
      size = candidate;
      break;
    }
  }
  if (!lines.length) {
    throw new EinkLearningPageError("听写提示超过最大三行上限", {
      code: "LEARNING_PAGE_TEXT_TOO_LONG"
    });
  }
  const lineHeight = Math.round(size * 1.28);
  const middleBaseline = DICTATION_CUE.centerY + size * 0.35;
  const firstBaseline =
    middleBaseline - ((lines.length - 1) * lineHeight) / 2;
  return lines.map((line, index) =>
    textElement({
      x: EINK_WIDTH / 2,
      y: Math.round(firstBaseline + index * lineHeight),
      text: line,
      size,
      weight: 700,
      anchor: "middle"
    })
  );
}

function dictationAnswerElements(model, textScale) {
  const answers = Array.isArray(model.answers)
    ? model.answers.map(clean).filter(Boolean)
    : [];
  if (
    answers.length === 0 ||
    answers.length > DICTATION_ANSWER_LAYOUT.maxItems
  ) {
    throw new EinkLearningPageError("听写核对页必须包含 1～24 项答案", {
      code: "LEARNING_PAGE_TEXT_TOO_LONG"
    });
  }
  const layout = chooseDictationAnswerLayout(answers, textScale);
  return [
    ...layout.dividerXs.map(
      (x) => `<rect x="${x}" y="82" width="1" height="382"/>`
    ),
    ...answers.map((answer, index) => {
      if (!dictationAnswerFits(answer, layout)) {
        throw new EinkLearningPageError("听写答案超出单栏可读宽度", {
          code: "LEARNING_PAGE_TEXT_TOO_LONG"
        });
      }
      const column = Math.floor(index / layout.rowsPerColumn);
      const row = index % layout.rowsPerColumn;
      const numberX = layout.numberStartX + column * layout.columnStep;
      const textX = layout.textStartX + column * layout.columnStep;
      const y =
        layout.firstBaseline +
        row * layout.rowHeight;
      return [
        textElement({
          x: numberX,
          y,
          text: `${index + 1}.`,
          size: 18
        }),
        textElement({
          x: textX,
          y,
          text: answer,
          size: layout.size,
          weight: 700
        })
      ];
    }).flat()
  ];
}

export function buildLearningPageSvg(
  model,
  { textScale = "default" } = {}
) {
  const scale = normalizeTextScale(textScale) || "default";
  const variant = String(model.variant || "").trim();
  let body;
  let footerText = "";
  if (variant === "dictation_cue") {
    body = dictationCueElements(model, scale);
  } else if (variant === "dictation_answers") {
    body = dictationAnswerElements(model, scale);
  } else {
    const bodyText = clean(model.body);
    if (!bodyText) {
      throw new EinkLearningPageError("学习页面没有可显示的安全内容");
    }
    const layout = layoutTextPage(bodyText, {
      width: BODY.width,
      height: BODY.height,
      textScale: scale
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

export async function renderEinkLearningPage(
  model,
  { textScale = "default" } = {}
) {
  ensureEinkFonts();
  const scale = normalizeTextScale(textScale) || "default";
  const rendered = await rasterizeSvg(
    buildLearningPageSvg(model, { textScale: scale })
  );
  if (rendered.frame.length !== EINK_FRAME_BYTES) {
    throw new EinkLearningPageError("学习页面帧长度错误", {
      status: 500,
      code: "LEARNING_PAGE_FRAME_INVALID"
    });
  }
  return {
    ...rendered,
    layoutVersion: EINK_LEARNING_LAYOUT_VERSION,
    textScale: scale
  };
}
