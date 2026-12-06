# Skill: UI audit

The owner expects a polished, modern light workspace and reacts strongly to cramped, wasteful or jerky UI. Audit every UI change from screenshots taken with real data, desktop 1440x900 and mobile 390x844.

## Visual system to respect (see `AGENTS.md` UI decisions)

- Signed-in workspace, Smart Meter Reading and Graphs are **light only** (no dark mode unless the owner asks). Blue fluid gradient canvas, glass header, `workspace.css` tokens.
- Fonts: Inter and Overused Grotesk (loaded locally). Icons: pinned Lucide SVG through `ui/panel-icons.js`.
- Readings and equipment names dark and readable; supporting labels solid slate.
- Motion: short CSS transitions on transform/opacity; reduced motion and `data-panel-motion="off"` make changes instant; stop animation in hidden tabs.

## Checklist

1. Hierarchy: one clear title per surface; primary action obvious; secondary actions quieter (icon buttons with tooltips for repeated row actions).
2. Density: long lists (32 JRE equipment, 63 meters) must not grow to thousands of pixels; prefer one-line headers, collapsible detail, search.
3. Spacing on an 8 px grid; aligned numeric columns; no orphan lines or wrapped labels in buttons.
4. Mobile: no horizontal scroll, 44 px touch targets, sticky bars do not hide inputs.
5. Hover and focus: highlights cover the whole logical group (see the v0.11.72 equipment-group fix), focus-visible rings single and clear.
6. Drag and drop: lifted item (scale about 1.02 and shadow), neighbours glide with FLIP transforms, settle animation, keyboard alternative with live announcements.
7. Wording: ordinary and concise in English, Simplified Chinese and Indonesian; no em dashes; units and equipment names keep official spelling.
8. States: empty, loading, error, stale/held (greyed with age), disabled; never show a fabricated zero.
