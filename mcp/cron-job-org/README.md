# cron-job.org MCP

Local stdio MCP server for managing cron-job.org jobs from Codex.

## Credential

Add a newly generated key to the project-root `.env` file:

```env
CRON_JOB_API_KEY=replace_with_your_new_key
```

The `.env` file is ignored by Git. The server also accepts the same variable from
the process environment.

## Register with Codex

```powershell
codex mcp add cron-job-org -- node "C:\Users\0125024\Documents\sync_rocket_75\mcp\cron-job-org\server.js"
```

Restart Codex after registration. Verify with `codex mcp get cron-job-org`.
