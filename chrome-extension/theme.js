// Copyright 2026 Vitaly Pikov. SPDX-License-Identifier: Apache-2.0.
/**
 * Dark at night and light by day, as in the window of the program. What the
 * user chose holds until the next change of day and night.
 */
const MORNING = 7;
const EVENING = 20;

export function themeAt(chosen, now = new Date()) {
    if (chosen?.until > now.getTime()) {
        return chosen.value;
    }
    const hour = now.getHours();
    return hour >= EVENING || hour < MORNING ? "dark" : "light";
}

/** The other theme, and until when it holds. */
export function otherTheme(theme, now = new Date()) {
    const hour = now.getHours(), until = new Date(now);
    until.setHours(hour < MORNING ? MORNING : hour < EVENING ? EVENING : 24 + MORNING, 0, 0, 0);
    return { value: theme === "dark" ? "light" : "dark", until: until.getTime() };
}
