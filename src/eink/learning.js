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
  truncateWithEllipsis
} from "./text-layout.js";

export const EINK_LEARNING_LAYOUT_VERSION = "eink-learning-v2";

const HEADER = Object.freeze({ leftX: 24, rightX: 776, baseline: 42 });
const DIVIDER_Y = 64;
const FOOTER_BASELINE = 464;
const HEADER_GAP = 24;
const HEADER_LEFT_SIZE = 26;
const HEADER_RIGHT_SIZE = 24;
const FOOTER_SIZE = 18;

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

export function buildLearningPageSvg(model) {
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
  const body = layout.lines.map((line, lineIndex) =>
    textElement({
      x: BODY.x,
      y: firstBaseline + lineIndex * layout.lineHeight,
      text: line,
      size: layout.fontSize
    })
  );
  const footerText = truncateWithEllipsis(
    clean(model.footer) || "按设备语音提示继续学习",
    BODY.width,
    FOOTER_SIZE
  );
  return svgDocument([
    `<rect width="${EINK_WIDTH}" height="${EINK_HEIGHT}" fill="white"/>`,
    ...headerElements(model),
    `<rect x="0" y="${DIVIDER_Y}" width="${EINK_WIDTH}" height="2" fill="black"/>`,
    ...body,
    textElement({
      x: BODY.x,
      y: FOOTER_BASELINE,
      text: footerText,
      size: FOOTER_SIZE
    })
  ]);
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
