// Who to tell when a workflow's run ends. Saved on the workflow row.
export type NotificationSettings = {
  // "failure" = only failed runs, "always" = every finished run.
  on: "never" | "failure" | "always"
  // Comma-separated email addresses.
  email?: string
  // A Slack incoming-webhook URL, encrypted with lib/secrets.ts.
  slackWebhook?: string
}
