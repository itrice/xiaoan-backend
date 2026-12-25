import test from "node:test";
import assert from "node:assert/strict";
import {
  EINK_LEARNING_LAYOUT_VERSION,
  EinkLearningPageError,
  buildLearningPageSvg,
  renderEinkLearningPage
} from "../src/eink/learning.js";
import { chooseDictationAnswerLayout } from "../src/eink/dictation-layout.js";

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

test("听写提示默认 56px，仅显示居中提示并支持最多三行", () => {
  const oneLine = buildLearningPageSvg({
    variant: "dictation_cue",
    headerLeft: "英语 · 单词听写",
    headerRight: "3/12",
    body: "图书馆"
  });
  assert.match(oneLine, /font-size="56"/);
  assert.match(oneLine, /text-anchor="middle">图书馆/);
  assert.doesNotMatch(oneLine, /在纸上写出/);
  assert.doesNotMatch(oneLine, /font-size="18"/);

  const threeLines = buildLearningPageSvg({
    variant: "dictation_cue",
    headerLeft: "英语 · 单词听写",
    headerRight: "8/12",
    body: "这是一个用于验证三行固定字号显示效果的中文释义内容。"
  });
  assert.match(threeLines, /font-size="56"/);
  assert.equal((threeLines.match(/font-size="56"/g) || []).length, 3);

  assert.throws(
    () =>
      buildLearningPageSvg({
        variant: "dictation_cue",
        headerLeft: "英语 · 单词听写",
        headerRight: "8/12",
        body: "第一行文字。".repeat(30)
      }),
    (error) =>
      error instanceof EinkLearningPageError &&
      error.code === "LEARNING_PAGE_TEXT_TOO_LONG"
  );
});

test("听写完成页一屏显示最多 24 项长单词和四字成语答案", async () => {
  const englishAnswers = [
    "environment",
    "communication",
    "international",
    "university",
    "dictionary",
    "grandparents",
    "supermarket",
    "important",
    "beautiful",
    "different",
    "interesting",
    "favorite",
    "restaurant",
    "bookstore",
    "library",
    "museum",
    "vegetable",
    "breakfast",
    "weather",
    "holiday",
    "science",
    "welcome",
    "computer",
    "photograph"
  ];
  const english = buildLearningPageSvg({
    variant: "dictation_answers",
    headerLeft: "英语单词听写 · 已完成",
    headerRight: "共 24 项",
    answers: englishAnswers
  });
  assert.match(english, /共 24 项/);
  assert.match(english, /communication/);
  assert.match(english, /24\./);
  assert.match(
    english,
    /<text x="60" y="131" font-size="27" font-weight="700" text-anchor="start">communication<\/text>/
  );
  assert.match(
    english,
    /<text x="458" y="461" font-size="27" font-weight="700" text-anchor="start">photograph<\/text>/
  );
  assert.match(
    english,
    /<rect x="404" y="82" width="1" height="382"\/>/
  );
  assert.doesNotMatch(english, /中文提示|正确单词/);
  const rendered = await renderEinkLearningPage({
    variant: "dictation_answers",
    headerLeft: "语文词语听写 · 已完成",
    headerRight: "共 24 项",
    answers: [
      "春暖花开",
      "鸟语花香",
      "井井有条",
      "兴致勃勃",
      "迫不及待",
      "一目了然",
      "小心翼翼",
      "兴高采烈",
      "五颜六色",
      "三心二意",
      "专心致志",
      "半途而废",
      "坚持不懈",
      "精益求精",
      "实事求是",
      "一丝不苟",
      "全神贯注",
      "自言自语",
      "无忧无虑",
      "大雨倾盆",
      "风和日丽",
      "山清水秀",
      "花红柳绿",
      "生机勃勃"
    ]
  });
  assert.equal(rendered.frame.length, 48000);
  assert.ok(rendered.frame.some((byte) => byte !== 0xff));

  assert.throws(
    () =>
      buildLearningPageSvg({
        variant: "dictation_answers",
        headerLeft: "英语单词听写 · 已完成",
        headerRight: "共 25 项",
        answers: [...englishAnswers, "twentyfifth"]
      }),
    (error) =>
      error instanceof EinkLearningPageError &&
      error.code === "LEARNING_PAGE_TEXT_TOO_LONG"
  );
  assert.throws(
    () =>
      buildLearningPageSvg({
        variant: "dictation_answers",
        headerLeft: "英语单词听写 · 已完成",
        headerRight: "共 1 项",
        answers: ["Where did you go over the summer holidays, Binbin?"]
      }),
    (error) =>
      error instanceof EinkLearningPageError &&
      error.code === "LEARNING_PAGE_TEXT_TOO_LONG"
  );
});

test("学习正文按五档字号重新排版且不改变默认页面", () => {
  const model = { body: "请认真阅读题目" };
  const sizes = Object.fromEntries(
    ["xsmall", "small", "default", "large", "xlarge"].map((scale) => {
      const svg = buildLearningPageSvg(model, { textScale: scale });
      const match = /font-size="(\d+)"[^>]*>请认真阅读题目</.exec(svg);
      assert.ok(match, `missing body text for ${scale}`);
      return [scale, Number(match[1])];
    })
  );
  assert.deepEqual(sizes, {
    xsmall: 20,
    small: 24,
    default: 28,
    large: 34,
    xlarge: 40
  });
  assert.equal(
    buildLearningPageSvg(model),
    buildLearningPageSvg(model, { textScale: "default" })
  );
});

test("听写提示按字号档位调整，大字号放不下时回退而不截断", () => {
  const shortCue = {
    variant: "dictation_cue",
    headerLeft: "英语 · 单词听写",
    body: "图书馆"
  };
  assert.match(
    buildLearningPageSvg(shortCue, { textScale: "xsmall" }),
    /font-size="40"/
  );
  assert.match(
    buildLearningPageSvg(shortCue, { textScale: "small" }),
    /font-size="48"/
  );
  assert.match(
    buildLearningPageSvg(shortCue, { textScale: "default" }),
    /font-size="56"/
  );
  assert.match(
    buildLearningPageSvg(shortCue, { textScale: "large" }),
    /font-size="64"/
  );
  assert.match(
    buildLearningPageSvg(shortCue, { textScale: "xlarge" }),
    /font-size="72"/
  );

  const denseCue = {
    ...shortCue,
    body: "这是一个用于验证大字号放不下时仍完整显示并回退到可读字号的中文释义内容。"
  };
  const dense = buildLearningPageSvg(denseCue, { textScale: "xlarge" });
  assert.doesNotMatch(dense, /font-size="72"/);
  assert.match(dense, /font-size="56"|font-size="60"|font-size="64"|font-size="68"/);
  const visibleText = [
    ...dense.matchAll(/text-anchor="middle">([^<]*)<\/text>/g)
  ].map((match) => match[1]).join("");
  assert.equal(visibleText, denseCue.body);
});

test("听写完成页大字号可改用三栏，不为放大截断长单词", () => {
  const answers = Array.from({ length: 24 }, (_, index) =>
    index === 1 ? "communication" : `word${index + 1}`
  );
  const large = buildLearningPageSvg(
    {
      variant: "dictation_answers",
      headerLeft: "英语单词听写 · 已完成",
      headerRight: "共 24 项",
      answers
    },
    { textScale: "large" }
  );
  assert.match(large, /<rect x="270" y="82"/);
  assert.match(large, /<rect x="528" y="82"/);
  assert.match(
    large,
    /<text x="44" y="143" font-size="29" font-weight="700" text-anchor="start">communication<\/text>/
  );
  assert.match(large, /font-size="29"[^>]*>word24<\/text>/);
  assert.doesNotMatch(large, /font-size="31"/);
});

test("大字号听写答案不会压到右下角状态条", () => {
  for (const scale of ["large", "xlarge"]) {
    for (const count of [18, 20, 24]) {
      const layout = chooseDictationAnswerLayout(
        Array.from({ length: count }, (_, index) => `word${index + 1}`),
        scale
      );
      const lastBaseline =
        layout.firstBaseline + (layout.rowsPerColumn - 1) * layout.rowHeight;
      assert.ok(
        lastBaseline + layout.size * 0.35 <= 440,
        `${scale}/${count} overlaps the x620..792 y440..476 status strip`
      );
    }
  }
});
