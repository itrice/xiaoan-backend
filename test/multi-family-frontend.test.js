import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const html = fs.readFileSync(
  path.join(process.cwd(), "public/index.html"),
  "utf8"
);
const app = fs.readFileSync(path.join(process.cwd(), "public/app.js"), "utf8");
const css = fs.readFileSync(
  path.join(process.cwd(), "public/styles.css"),
  "utf8"
);

test("M11.3 前端：顶栏当前孩子选择器与系统配置入口", () => {
  for (const id of [
    "student-switcher",
    "student-switcher-button",
    "student-switcher-menu",
    "student-switcher-name",
    "student-switcher-meta",
    "settings-entry-subjects-title",
    "settings-index-subjects",
    "settings-subjects",
    "settings-subjects-student",
    "settings-subjects-body",
    "family-audit-list"
  ]) {
    assert.ok(html.includes(`id="${id}"`), `缺少 ${id}`);
  }
  assert.match(html, /href="#settings\/subjects"/);
  assert.match(html, /aria-label="切换当前孩子"/);
  assert.match(app, /设备绑定的孩子固定，不随家长切换/);
});

test("M11.3 前端：切换当前孩子后刷新学习页面", () => {
  assert.match(app, /function loadFamilyContext/);
  assert.match(app, /api\("\/api\/family\/current-student"\)/);
  assert.match(app, /method: "PUT"[\s\S]{0,80}studentId/);
  assert.match(app, /async function switchCurrentStudent/);
  assert.match(app, /async function refreshAfterStudentChange/);
  for (const loader of [
    "loadBootstrap",
    "loadHomeSummary",
    "loadDashboard",
    "loadQuestions",
    "loadFeedback",
    "loadKnowledge",
    "loadNextReview",
    "loadVocabModule"
  ]) {
    assert.ok(app.includes(loader), `缺少刷新入口 ${loader}`);
  }
});

test("M11.3 前端：孩子×学科设置与数学首次设置", () => {
  assert.match(app, /async function loadSubjectSettings/);
  assert.match(app, /`\/api\/family\/students\/\$\{id\}\/subject-books`/);
  assert.match(app, /subject: "math"/);
  assert.match(app, /已有数学教材，修改必须进入预演、确认、执行流程/);
  assert.match(app, /首次设置数学教材/);
  assert.match(app, /saveVocabSubjectBook/);
  assert.match(app, /自动选择（不指定）/);
});

test("M11.3 前端：教材切换预演、跨年级原因、回滚与失败提示", () => {
  assert.match(app, /studentId: state\.curriculumStudentId/);
  assert.match(app, /confirmCrossGrade: state\.curriculumConfirmCrossGrade/);
  assert.match(app, /gradeChangeReason: state\.curriculumGradeReason/);
  assert.match(app, /function promptCrossGradeReason/);
  assert.match(app, /async function submitCrossGradePrompt|function submitCrossGradePrompt/);
  assert.match(app, /async function rollbackCurriculumSwitch/);
  assert.match(app, /function showCurriculumError/);
  assert.match(app, /切换失败：\$\{error\.message\}/);
  assert.match(app, /跨年级原因已写入审计/);
  for (const id of [
    "cross-grade-dialog",
    "cross-grade-reason",
    "cross-grade-confirm-button",
    "curriculum-rollback-button",
    "curriculum-error"
  ]) {
    assert.ok(html.includes(`id="${id}"`), `缺少 ${id}`);
  }
});

test("M11.3 前端：审计页展示家庭操作与教材切换", () => {
  assert.match(html, /id="family-audit-list"/);
  assert.match(app, /api\("\/api\/family\/audit\?limit=20"\)/);
  assert.match(app, /function renderFamilyAudit/);
  assert.match(app, /student\.current_selected/);
  assert.match(app, /student\.curriculum_switched/);
  assert.match(app, /操作人 \$\{familyAuditActorLabel\(event\)\} · 结果 成功/);
  assert.match(app, /跨年级原因：\$\{log\.result\.gradeChange\.reason\}/);
});

test("M11.3 前端：小屏与 1440 宽布局兜底使用既有断点与字号 token", () => {
  assert.match(css, /\.student-switcher\s*\{[^}]*min-width:\s*0/s);
  assert.match(css, /\.student-switcher-menu\s*\{[^}]*max-width:\s*calc\(100vw - 32px\)/s);
  assert.match(css, /@media \(max-width: 560px\)[\s\S]*\.student-switcher-menu[\s\S]*position: fixed/);
  assert.match(css, /\.subject-book-grid\s*\{[^}]*minmax\(0,\s*1fr\)/s);
  assert.match(css, /@media \(max-width: 820px\)[\s\S]*\.subject-book-grid\s*\{[^}]*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.curriculum-dialog\s*\{[^}]*max-width:\s*calc\(100vw - 32px\)/s);
  assert.match(css, /\.curriculum-error\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  assert.match(css, /\.student-switcher-copy strong\s*\{[^}]*font-size:\s*var\(--text-label\)/s);
  assert.match(css, /\.subject-book-current\s*\{[^}]*font-size:\s*var\(--text-body\)/s);
});
