# Quick guide

Open **Quick guide** in the top bar. Use Back and Next to walk through periods, entry, import, utilities, recovery, exports, Historian and Graphs. Use Pause to stop the illustrations, or Escape to close. The guide uses sample diagrams and leaves your readings alone.

The invitation stays dismissed for this account in this browser. You can still open the guide from the top bar. Reduced motion removes cursor and entry effects. Guide text follows the selected language.

## Maintainer checks

Guide code, styles and full translations load on demand. A failed load leaves a retry message. `midea_guide_seen_v1` keeps up to 50 account UUIDs in localStorage for invitation dismissal. It carries no readings, usernames, credentials or saved progress.

Run `tests/browser/guide.spec.js` in desktop and mobile Chromium to check focus, shortcuts, pause, language switching, load failure and account changes. Account changes close the guide and invalidate pending loads.
