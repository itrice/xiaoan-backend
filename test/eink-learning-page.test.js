import test from "node:test";
import assert from "node:assert/strict";
import {
  EINK_LEARNING_LAYOUT_VERSION,
  EinkLearningPageError,
  buildLearningPageSvg,
  renderEinkLearningPage
} from "../src/eink/learning.js";

test("学习页面复用现有墨水屏排版并输出 48000 字节 1bpp 帧", async () => {
  const model = {
    headerLeft: "数学 · 独立练习",
    headerRight: "1/3",
    body: "同分母分数相加时，分母保持不变，只把分子相加。",
    footer: "先独立尝试；需要提示时请语音请求"
  };
  const svg = buildLearningPageSvg(model);
  assert.match(svg, /数学 · 独立练习/);
  assert.match(svg, /同分母分数/);
  assert.match(svg, /先独立尝试/);

  const rendered = await renderEinkLearningPage(model);
  assert.equal(rendered.frame.length, 48000);
  assert.equal(rendered.layoutVersion, EINK_LEARNING_LAYOUT_VERSION);
  assert.equal(rendered.frame[0] & 0x80, 0x80);
  assert.ok(rendered.frame.some((byte) => byte !== 0xff));
});

test("学习页面拒绝空内容和超出单页可读范围的内容", async () => {
  assert.throws(
    () => buildLearningPageSvg({ body: "   " }),
    (error) =>
      error instanceof EinkLearningPageError &&
      error.status === 422 &&
      error.code === "LEARNING_PAGE_UNRENDERABLE"
  );
  const tooLong = "这是一段确定无法放入单页的文字。".repeat(80);
  await assert.rejects(
    () => renderEinkLearningPage({ body: tooLong }),
    (error) =>
      error instanceof EinkLearningPageError &&
      error.status === 422 &&
      error.code === "LEARNING_PAGE_TEXT_TOO_LONG"
  );
});

test("听写页面可显示带声调的语文拼音和英语中文释义", () => {
  const chineseSvg = buildLearningPageSvg({
    headerLeft: "语文 · 词语听写",
    headerRight: "1/12",
    body: "拼音：chūn tiān\n\n请听语音，在纸上写出对应的词语。",
    footer: "听不清可语音请求重听"
  });
  assert.match(chineseSvg, /拼音：chūn tiān/);
  assert.doesNotMatch(chineseSvg, /春天/);

  const englishSvg = buildLearningPageSvg({
    headerLeft: "英语 · 单词听写",
    headerRight: "1/12",
    body: "中文释义：苹果\n\n请听语音，在纸上写出对应的单词。",
    footer: "听不清可语音请求重听"
  });
  assert.match(englishSvg, /中文释义：苹果/);
  assert.doesNotMatch(englishSvg, /apple/i);
});
