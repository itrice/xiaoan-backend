import { clean, measure } from "./text-layout.js";

export const DICTATION_ANSWER_LAYOUT = Object.freeze({
  maxItems: 24,
  rowsPerColumn: 12,
  size: 27,
  firstBaseline: 98,
  rowHeight: 33,
  maxWidth: 318
});

export function dictationAnswerFits(value) {
  const answer = clean(value);
  return (
    Boolean(answer) &&
    measure(answer, DICTATION_ANSWER_LAYOUT.size, 700) <=
      DICTATION_ANSWER_LAYOUT.maxWidth
  );
}
