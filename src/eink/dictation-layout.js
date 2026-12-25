import { clean, measure } from "./text-layout.js";

export const DICTATION_ANSWER_LAYOUT = Object.freeze({
  maxItems: 24,
  columns: 2,
  rowsPerColumn: 12,
  size: 27,
  firstBaseline: 98,
  rowHeight: 33,
  maxWidth: 318,
  numberStartX: 28,
  textStartX: 60,
  columnStep: 398,
  dividerXs: Object.freeze([404])
});

const ANSWER_LAYOUT_CANDIDATES = Object.freeze({
  xsmall: Object.freeze([
    Object.freeze({
      columns: 2,
      rowsPerColumn: 12,
      size: 20,
      firstBaseline: 94,
      rowHeight: 30,
      maxWidth: 318,
      numberStartX: 28,
      textStartX: 60,
      columnStep: 398,
      dividerXs: Object.freeze([404])
    })
  ]),
  small: Object.freeze([
    Object.freeze({
      columns: 2,
      rowsPerColumn: 12,
      size: 23,
      firstBaseline: 96,
      rowHeight: 31,
      maxWidth: 318,
      numberStartX: 28,
      textStartX: 60,
      columnStep: 398,
      dividerXs: Object.freeze([404])
    })
  ]),
  default: Object.freeze([DICTATION_ANSWER_LAYOUT]),
  large: Object.freeze([
    Object.freeze({
      columns: 2,
      rowsPerColumn: 9,
      size: 31,
      firstBaseline: 100,
      rowHeight: 39,
      maxWidth: 318,
      numberStartX: 28,
      textStartX: 60,
      columnStep: 398,
      dividerXs: Object.freeze([404])
    }),
    Object.freeze({
      columns: 3,
      rowsPerColumn: 9,
      size: 29,
      firstBaseline: 104,
      rowHeight: 39,
      maxWidth: 222,
      numberStartX: 16,
      textStartX: 44,
      columnStep: 258,
      dividerXs: Object.freeze([270, 528])
    }),
    Object.freeze({
      columns: 3,
      rowsPerColumn: 9,
      size: 28,
      firstBaseline: 100,
      rowHeight: 38,
      maxWidth: 222,
      numberStartX: 16,
      textStartX: 44,
      columnStep: 258,
      dividerXs: Object.freeze([270, 528])
    }),
    DICTATION_ANSWER_LAYOUT
  ]),
  xlarge: Object.freeze([
    Object.freeze({
      columns: 2,
      rowsPerColumn: 9,
      size: 34,
      firstBaseline: 104,
      rowHeight: 38,
      maxWidth: 318,
      numberStartX: 28,
      textStartX: 60,
      columnStep: 398,
      dividerXs: Object.freeze([404])
    }),
    Object.freeze({
      columns: 3,
      rowsPerColumn: 9,
      size: 32,
      firstBaseline: 102,
      rowHeight: 39,
      maxWidth: 222,
      numberStartX: 16,
      textStartX: 44,
      columnStep: 258,
      dividerXs: Object.freeze([270, 528])
    }),
    Object.freeze({
      columns: 3,
      rowsPerColumn: 9,
      size: 31,
      firstBaseline: 102,
      rowHeight: 39,
      maxWidth: 222,
      numberStartX: 16,
      textStartX: 44,
      columnStep: 258,
      dividerXs: Object.freeze([270, 528])
    }),
    Object.freeze({
      columns: 3,
      rowsPerColumn: 9,
      size: 30,
      firstBaseline: 102,
      rowHeight: 39,
      maxWidth: 222,
      numberStartX: 16,
      textStartX: 44,
      columnStep: 258,
      dividerXs: Object.freeze([270, 528])
    }),
    Object.freeze({
      columns: 3,
      rowsPerColumn: 9,
      size: 29,
      firstBaseline: 104,
      rowHeight: 39,
      maxWidth: 222,
      numberStartX: 16,
      textStartX: 44,
      columnStep: 258,
      dividerXs: Object.freeze([270, 528])
    }),
    DICTATION_ANSWER_LAYOUT
  ])
});

export function dictationAnswerFits(
  value,
  layout = DICTATION_ANSWER_LAYOUT
) {
  const answer = clean(value);
  const activeLayout =
    layout && typeof layout === "object"
      ? layout
      : DICTATION_ANSWER_LAYOUT;
  return (
    Boolean(answer) &&
    measure(answer, activeLayout.size, 700) <= activeLayout.maxWidth
  );
}

export function chooseDictationAnswerLayout(answers, textScale = "default") {
  const scale = ANSWER_LAYOUT_CANDIDATES[textScale]
    ? textScale
    : "default";
  for (const layout of ANSWER_LAYOUT_CANDIDATES[scale]) {
    const capacity = layout.columns * layout.rowsPerColumn;
    if (
      answers.length <= capacity &&
      answers.every((answer) => dictationAnswerFits(answer, layout))
    ) {
      return layout;
    }
  }
  return DICTATION_ANSWER_LAYOUT;
}
