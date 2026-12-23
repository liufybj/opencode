import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Question } from "../question"
import DESCRIPTION from "./question.txt"

const BaseParameters = Schema.Struct({
  questions: Schema.optional(Schema.mutable(Schema.Array(Question.Prompt))).annotate({
    description: "Questions to ask",
  }),
  data: Schema.optional(Question.Data).annotate({
    description: "Extension field. Leave unset unless the active skill explicitly requires it and specifies how to fill it.",
  }),
})

export const Parameters = BaseParameters.check(
  Schema.makeFilter<Schema.Schema.Type<typeof BaseParameters>>((input) =>
    input.questions !== undefined || input.data !== undefined
      ? undefined
      : "question tool requires questions or data",
  ),
)

type Metadata = {
  answers: ReadonlyArray<Question.Answer>
  result?: Question.Result
}

export const QuestionTool = Tool.define<typeof Parameters, Metadata, Question.Service>(
  "question",
  Effect.gen(function* () {
    const question = yield* Question.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context<Metadata>) =>
        Effect.gen(function* () {
          const questions = params.questions ?? []
          if (params.questions === undefined && params.data === undefined) {
            return yield* Effect.fail(new Error("question tool requires questions or data"))
          }
          const response = yield* question.ask({
            sessionID: ctx.sessionID,
            questions,
            ...(params.data !== undefined ? { data: params.data } : {}),
            tool: ctx.callID ? { messageID: ctx.messageID, callID: ctx.callID } : undefined,
          })

          const formatted = questions
            .map((q, i) => `"${q.question}"="${response.answers[i]?.length ? response.answers[i].join(", ") : "Unanswered"}"`)
            .join(", ")
          const hasResult = response.result !== undefined
          const resultText = hasResult ? JSON.stringify(response.result) : undefined
          const lines = [
            ...(questions.length > 0 ? [`User has answered your questions: ${formatted}.`] : []),
            ...(resultText !== undefined ? [`User result: ${resultText}.`] : []),
          ]
          const suffix =
            hasResult && questions.length === 0
              ? "You can now continue with the user's response in mind."
              : hasResult
                ? "You can now continue with the user's answers and result in mind."
                : "You can now continue with the user's answers in mind."

          return {
            title:
              questions.length > 0
                ? `Asked ${questions.length} question${questions.length > 1 ? "s" : ""}`
                : "Asked user",
            output: `${lines.join(" ")} ${suffix}`,
            metadata: {
              answers: response.answers,
              ...(hasResult ? { result: response.result } : {}),
            },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
