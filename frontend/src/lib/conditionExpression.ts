export const CONDITION_OPERATORS = ['==', '!=', '>', '<', '>=', '<='] as const;

export type ConditionOperator = typeof CONDITION_OPERATORS[number];

export type ConditionParts = {
    variable: string;
    operator: ConditionOperator;
    value: string;
};

/**
 * Parse a simple comparison expression used by the Transition inspector.
 * Complex expressions remain editable in the raw expression field.
 */
export function parseConditionExpression(expression: string): ConditionParts | null {
    const match = expression.match(/^\s*([A-Za-z0-9_.$:-]+)\s*(==|!=|>=|<=|>|<)\s*([A-Za-z0-9_.$:+-]+|"[^"]*"|'[^']*')\s*$/);
    if (!match) return null;

    const [, variable, operator, value] = match;
    if (!variable.trim() || !value.trim()) return null;
    if (!CONDITION_OPERATORS.includes(operator as ConditionOperator)) return null;

    return {
        variable: variable.trim(),
        operator: operator as ConditionOperator,
        value: value.trim()
    };
}

export function formatConditionExpression(parts: ConditionParts): string {
    const variable = parts.variable.trim();
    const value = parts.value.trim();
    if (!variable || !value) return '';
    return `${variable} ${parts.operator} ${value}`;
}
