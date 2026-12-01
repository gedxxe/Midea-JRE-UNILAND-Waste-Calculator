# Save, sync and recover

## Verify a save

The sync pill reports recent save time, pending sync or copies to review. Open it to see the tab copy and last confirmed account save. Choose **Save** to send pending work and verify the account's copy. Incomplete electricity, gas, Water and other readings can autosave. Copying a finished report still requires valid calculations.

Dates and mode select a period. The account workspace keeps the active factory drafts, and Historian shows dated working copies plus older checkpoints. **Delete saved draft** clears the active workspace. Period history and checkpoints remain.

## Recover work

- If syncing fails, keep the browser open, open the pill and choose **Retry draft sync**. If there is a conflict, review the account copy and choose **Load saved draft** or **Keep this draft**.
- Another tab may have a pending copy. Select it in the sync panel to review and confirm. A single valid local copy may be recovered automatically. Different or damaged copies stay available for review.
- Use **Draft backup and restore** in the same panel. A backup is owner-bound and may contain incomplete work and queued periods. Keep it private. Backup v5 supports up to 2 MB with the departed-period journal. Older formats use the 256 KB limit and preserve a journal they omit.

Auth expiry, sign-out and period changes preserve pending work when local storage permits it. Browser storage contains readings and is unencrypted. A hidden or closed tab can attempt a final sync. Wait for account confirmation to verify a cross-device copy.

## Maintain the queue

- `ui/drafts.js` waits 3 seconds idle and at most 15 seconds during continuous editing, with at least 5 seconds between attempts. Failed attempts back off from 30 seconds up to 5 minutes. Requests carry up to eight queued periods and six active drafts.
- `server/drafts.js` commits the workspace and updated periods under an owner lock. Version checks reject concurrent changes. Exact retries can be acknowledged without another write. A workspace acknowledgment alone cannot clear pending period writes.
- Navigation reads the destination before replacing it. Offline edits remain recoverable. A conflict with an unseen saved value needs an explicit choice. Tests cover account changes, old layouts, queue limits and exact sent-content acknowledgment.
- Migration 007 creates period autosaves. Rollback guards block stale writers. Use a compatible version to edit protected records. [Release process](releases.md).
