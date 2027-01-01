import * as assert from "assert";
import { markProposedChoice } from "../../utils/promptChoiceUtils";

/** The titles of the choices marked as selected once the question is received */
function proposed(prompt: any): string[] {
  const question = {
    type: "select",
    choices: [
      { title: "Yes", value: true },
      { title: "No", value: false },
    ],
    ...prompt,
  };
  markProposedChoice(question);
  return question.choices
    .filter((choice: any) => choice.selected === true)
    .map((choice: any) => choice.title);
}

suite("Proposed choice of a question", () => {
  test("a yes/no question gives the index of its answer", () => {
    assert.deepStrictEqual(proposed({ initial: 1 }), ["No"]);
    assert.deepStrictEqual(proposed({ initial: 0 }), ["Yes"]);
  });

  test("a No declared as default wins over the index older CLI versions send with it", () => {
    assert.deepStrictEqual(proposed({ default: false, initial: 0 }), ["No"]);
  });

  test("a value is found before an index", () => {
    const choices = [
      { title: "two", value: 2 },
      { title: "one", value: 1 },
      { title: "zero", value: 0 },
    ];
    assert.deepStrictEqual(proposed({ choices, initial: 1 }), ["one"]);
  });

  test("a choice already marked by the CLI is kept", () => {
    const choices = [
      { title: "a", value: "a" },
      { title: "b", value: "b", selected: true },
    ];
    assert.deepStrictEqual(proposed({ choices, initial: "a" }), ["b"]);
  });

  test("nothing is marked without a proposed answer, or when it matches no choice", () => {
    assert.deepStrictEqual(proposed({}), []);
    assert.deepStrictEqual(proposed({ initial: "unknown" }), []);
    assert.deepStrictEqual(proposed({ initial: 9 }), []);
  });

  test("the other types of questions are left alone", () => {
    assert.deepStrictEqual(proposed({ type: "multiselect", initial: 1 }), []);
    assert.doesNotThrow(() => markProposedChoice({ type: "text", initial: 1 }));
    assert.doesNotThrow(() => markProposedChoice(undefined));
  });
});
