# Web Analytics

Vercel Web Analytics counts root page views on production. It loads only when `VERCEL=1` and `VERCEL_ENV=production`. Local, preview and CI builds omit it.

The build uses same-origin script and view paths from validated `VERCEL_OBSERVABILITY_CLIENT_CONFIG`, or the SDK's `/_vercel/insights/` defaults. Invalid configuration omits analytics. The browser accepts one root page view per document and strips query strings, fragments and extra fields. Keep account state, readings, reports, drafts and custom events out of this integration. Vercel processes its normal visit/device metadata.

## Enable or stop collection

Enable Web Analytics in the Vercel project and verify the same-origin script request, root page-view request and dashboard count on the reviewed production deployment. Mocked tests cover event filtering and blocked analytics. Confirm current pricing before changing the plan.

Set `WEB_ANALYTICS=off` in the production build environment or release `data-analytics="off"` on the HTML element to omit the loader. Use the project dashboard to stop collection immediately.

[Vercel HTML setup](https://vercel.com/docs/analytics/quickstart) · [Privacy](https://vercel.com/docs/analytics/privacy-policy) · [Limits](https://vercel.com/docs/analytics/limits-and-pricing).
