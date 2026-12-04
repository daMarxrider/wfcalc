/**
 * True for a number above zero. Unlike `x <= 0`, its negation also catches NaN, which is what
 * the guards on user input and divisions need.
 */
export const isPositive = (value: number): boolean => value > 0;

/** True when `value` is above `limit`; false for NaN, like isPositive. */
export const exceeds = (value: number, limit: number): boolean => value > limit;
