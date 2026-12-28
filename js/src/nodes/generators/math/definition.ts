import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { MathParams } from "../../../node-types"

export const mathNode: NodeDefinition<"math"> = {
    type: "math",
    displayName: "Math",
    description: "Adds, multiplies and more, on numbers",
    category: "GENERATORS",
    family: "numbers",

    ports: {
        // Aligned to the a/b rows, so a wired operand shows read-only.
        inputs: [
            { id: "in-param-a", formerIds: ["in-a"], name: "A", type: "number", alignWithParam: "a" },
            {
                id: "in-param-b", formerIds: ["in-b"], name: "B", type: "number", alignWithParam: "b",
                visibleWhen: { param: "operation", values: ["add", "subtract", "multiply", "divide", "min", "max", "mod", "pow"] },
            },
        ],
        outputs: [{ id: "out-result", name: "Result", type: "number" }],
    },

    parameters: {
        operation: {
            type: "select",
            label: "Operation",
            description: "Mathematical operation to perform",
            default: "add",
            hideLabel: true,
            options: [
                { label: "Add", value: "add" },
                { label: "Subtract", value: "subtract" },
                { label: "Multiply", value: "multiply" },
                { label: "Divide", value: "divide" },
                { label: "Sin", value: "sin" },
                { label: "Cos", value: "cos" },
                { label: "Abs", value: "abs" },
                { label: "Min", value: "min" },
                { label: "Max", value: "max" },
                { label: "Mod", value: "mod" },
                { label: "Pow", value: "pow" },
            ],
        },
        a: {
            type: "number",
            label: "A",
            description: "First operand (used if input A not connected)",
            default: 0,
        },
        b: {
            type: "number",
            label: "B",
            description: "Second operand (used if input B not connected)",
            default: 1,
            // Unary ops ignore B: the row and its port hide.
            visibleWhen: { param: "operation", values: ["add", "subtract", "multiply", "divide", "min", "max", "mod", "pow"] },
        },
    },

    getDefaultParams(): MathParams {
        return {
            operation: "add",
            a: 0,
            b: 1,
        }
    },

    async execute(
        params: MathParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // A wire into in-param-a / -b is in the params already (the native merge).
        const a = params.a ?? 0
        const b = params.b ?? 1
        const op = params.operation ?? "add"

        let result: number

        switch (op) {
            case "add":
                result = a + b
                break
            case "subtract":
                result = a - b
                break
            case "multiply":
                result = a * b
                break
            case "divide":
                result = b !== 0 ? a / b : 0
                break
            case "sin":
                result = Math.sin(a)
                break
            case "cos":
                result = Math.cos(a)
                break
            case "abs":
                result = Math.abs(a)
                break
            case "min":
                result = Math.min(a, b)
                break
            case "max":
                result = Math.max(a, b)
                break
            case "mod":
                result = b !== 0 ? a % b : 0
                break
            case "pow":
                result = Math.pow(a, b)
                break
            default:
                result = a
        }

        return [{ portId: "out-result", output: { type: "number", value: result } }]
    },
}
