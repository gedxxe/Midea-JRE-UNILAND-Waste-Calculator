# Workspace navigation

Use **Daily report** to enter readings. The top bar also opens **Smart Meter Reading**, **Graphs**, **Historian** and **Quick guide**. Open the account menu to change your password or sign out. Admins can manage accounts from that menu. Use **Save** to verify the active work and open the status pill for sync and recovery details.

| Path                     | View                |
| ------------------------ | ------------------- |
| /                        | Welcome and sign-in |
| /app                     | Daily report        |
| /iot-power-meter-reading | Smart Meter Reading |
| /app/monitoring          | Graphs              |
| /app/history             | Historian           |
| /app/accounts            | Account management  |

## Link to a workspace view

Protected routes wait for a valid session and any required password change. The initial link is held in memory through sign-in. Account switches, expiry and logout clear it. Opening the admin route as an operator returns to Daily report. The API checks ownership and roles independently.

Use Back and Forward with dialogs that have a route. Closing one returns to the previous workspace page, or to Daily report if opened directly. Quick guide and small dialogs keep the current URL. Route changes preserve the current draft. Keep readings, account IDs and credentials out of URLs and history state.

`routes.js` lists the workspace paths. The hosting layer must serve the app shell for those paths and forward API requests to their handlers. Public assets use root-relative URLs. Serve the site at the origin root and return 404 for unknown paths. [Deployment](deployment.md) · [Analytics scope](analytics.md).
