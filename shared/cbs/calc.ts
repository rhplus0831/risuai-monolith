/**
 * The `{{? ...}}` and trigger calculator, shared by the client and the server: `$name` reads a
 * chat variable and `@name` a global one, through `vars`.
 */
export type CalcVariables = {
    getChatVar: (key: string) => string;
    getGlobalChatVar: (key: string) => string;
};

function operatorPrecedence(code: number): number {
    switch (code) {
        case 43 /* + */:
        case 45 /* - */:
            return 2;
        case 42 /* * */:
        case 47 /* / */:
        case 37 /* % */:
            return 3;
        case 94 /* ^ */:
            return 4;
        case 60 /* < */:
        case 62 /* > */:
        case 124 /* | */:
        case 38 /* & */:
        case 8804 /* ≤ */:
        case 8805 /* ≥ */:
        case 61 /* = */:
        case 8800 /* ≠ */:
            return 1;
        case 33 /* ! */:
            return 5;
        default:
            return 0;
    }
}

const WHITESPACE_TEST_RE = /\s/;
const WHITESPACE_RE = /\s+/g;
const CHAT_VAR_RE = /\$([a-zA-Z0-9_]+)/g;
const GLOBAL_VAR_RE = /\@([a-zA-Z0-9_]+)/g;
const AND_RE = /&&/g;
const OR_RE = /\|\|/g;
const LTE_RE = /<=/g;
const GTE_RE = />=/g;
const EQ_RE = /==/g;
const NEQ_RE = /!=/g;
const NULL_RE = /null/gi;

/** A token `parseFloat` reads a number from, zero in any spelling (`0.0`, `-0`, `.0`, `0e5`) included. */
function pushRpnToken(token: string, output: string[], operatorStack: string[]) {
    if (!Number.isNaN(parseFloat(token))) {
        output.push(token);
        return;
    }
    if (token.length === 1) {
        const prec = operatorPrecedence(token.charCodeAt(0));
        if (prec !== 0) {
            pushRpnOperator(token, prec, output, operatorStack);
        }
    }
}

function pushRpnOperator(token: string, prec: number, output: string[], operatorStack: string[]) {
    const isRight = prec === 5;
    while (operatorStack.length > 0) {
        const top = operatorStack[operatorStack.length - 1];
        const topPrec = operatorPrecedence(top.charCodeAt(0));
        if ((isRight && prec < topPrec) || (!isRight && prec <= topPrec)) {
            output.push(operatorStack.pop()!);
        } else {
            break;
        }
    }
    operatorStack.push(token);
}

function toRPN(expression: string): string[] {
    if (WHITESPACE_TEST_RE.test(expression)) {
        expression = expression.replace(WHITESPACE_RE, "");
    }
    const output: string[] = [];
    const operatorStack: string[] = [];
    let tokenStart = 0;

    for (let i = 0; i < expression.length; i++) {
        const code = expression.charCodeAt(i);
        const prec = operatorPrecedence(code);
        if (prec === 0) {
            continue;
        }
        if (
            code === 45 /* - */ &&
            (i === 0 ||
                operatorPrecedence(expression.charCodeAt(i - 1)) !== 0 ||
                expression.charCodeAt(i - 1) === 40) /* ( */
        ) {
            continue;
        }
        pushRpnToken(i > tokenStart ? expression.slice(tokenStart, i) : "0", output, operatorStack);
        pushRpnOperator(expression[i], prec, output, operatorStack);
        tokenStart = i + 1;
    }

    pushRpnToken(tokenStart < expression.length ? expression.slice(tokenStart) : "0", output, operatorStack);

    while (operatorStack.length > 0) {
        output.push(operatorStack.pop()!);
    }

    return output;
}

function calculateRPN(tokens: string[]): number {
    const stack: number[] = [];

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const num = parseFloat(token);
        if (!Number.isNaN(num)) {
            stack.push(num);
        } else {
            const b = stack.pop()!;
            const a = stack.pop()!;
            switch (token) {
                case "+":
                    stack.push(a + b);
                    break;
                case "-":
                    stack.push(a - b);
                    break;
                case "*":
                    stack.push(a * b);
                    break;
                case "/":
                    stack.push(a / b);
                    break;
                case "^":
                    stack.push(a ** b);
                    break;
                case "%":
                    stack.push(a % b);
                    break;
                case "<":
                    stack.push(a < b ? 1 : 0);
                    break;
                case ">":
                    stack.push(a > b ? 1 : 0);
                    break;
                case "|":
                    stack.push(a || b);
                    break;
                case "&":
                    stack.push(a && b);
                    break;
                case "≤":
                    stack.push(a <= b ? 1 : 0);
                    break;
                case "≥":
                    stack.push(a >= b ? 1 : 0);
                    break;
                case "=":
                    stack.push(a === b ? 1 : 0);
                    break;
                case "≠":
                    stack.push(a !== b ? 1 : 0);
                    break;
                case "!":
                    stack.push(b ? 0 : 1);
                    break;
            }
        }
    }

    if (stack.length === 0) {
        return 0;
    }

    return stack.pop()!;
}

function executeRPNCalculation(text: string, vars: CalcVariables): number {
    if (text.includes("$")) {
        text = text.replace(CHAT_VAR_RE, (_, p1) => {
            const v = vars.getChatVar(p1);
            const parsed = parseFloat(v);
            return Number.isNaN(parsed) ? "0" : parsed.toString();
        });
    }
    if (text.includes("@")) {
        text = text.replace(GLOBAL_VAR_RE, (_, p1) => {
            const v = vars.getGlobalChatVar(p1);
            const parsed = parseFloat(v);
            return Number.isNaN(parsed) ? "0" : parsed.toString();
        });
    }
    if (text.includes("&&")) text = text.replace(AND_RE, "&");
    if (text.includes("||")) text = text.replace(OR_RE, "|");
    if (text.includes("<=")) text = text.replace(LTE_RE, "≤");
    if (text.includes(">=")) text = text.replace(GTE_RE, "≥");
    if (text.includes("==")) text = text.replace(EQ_RE, "=");
    if (text.includes("!=")) text = text.replace(NEQ_RE, "≠");
    if (text.includes("n") || text.includes("N")) text = text.replace(NULL_RE, "0");
    return calculateRPN(toRPN(text));
}

/**
 * Evaluates `text` innermost parentheses first, each group's number spliced back into its parent. A `$name` or
 * `@name` reads as its `parseFloat` (a numeric prefix: `12cats` reads 12), 0 when that is NaN; `null` in any case
 * reads 0, and an empty expression answers 0.
 */
export function calcString(text: string, vars: CalcVariables): number {
    if (!text.includes("(")) {
        return executeRPNCalculation(text, vars);
    }
    const depthText: string[] = [""];
    let start = 0;

    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code === 40 /* ( */) {
            if (i > start) {
                depthText[depthText.length - 1] += text.slice(start, i);
            }
            depthText.push("");
            start = i + 1;
        } else if (code === 41 /* ) */ && depthText.length > 1) {
            if (i > start) {
                depthText[depthText.length - 1] += text.slice(start, i);
            }
            const result = executeRPNCalculation(depthText.pop()!, vars);
            depthText[depthText.length - 1] += result;
            start = i + 1;
        }
    }

    if (start < text.length) {
        depthText[depthText.length - 1] += text.slice(start);
    }

    return executeRPNCalculation(depthText.length === 1 ? depthText[0] : depthText.join(""), vars);
}
