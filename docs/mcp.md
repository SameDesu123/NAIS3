# Local image generation with MCP

NAIS3 Desktop can accept text-to-image requests from a Model Context Protocol (MCP) client on the same computer. The server is off by default. It listens on the IPv4 loopback interface while NAIS3 is running. Browser and Android workspaces do not provide this server.

## Before you connect

A local connection does not keep a conversation local. Your client may record prompts, negative prompts, settings and tool results or forward them to an AI provider. Depending on its policies and your account settings, a provider may retain data, review it or use it for training. This applies to the prompts you give an agent even if image sharing is off.

An external service may prohibit requests for adult (NSFW) content or the transmission or analysis of such images. Even an unintended result can lead to warnings, restrictions or account suspension. Check the terms, retention settings and content policies of every service you use. You are responsible for the clients you connect, the permissions you grant, the content you send and any charges.

## Start the server

1. Open **Settings → MCP** in NAIS3 Desktop. The default port is `17321`. Choose a different unused port if needed and select **Apply**.
2. Turn on **Local MCP server**. Read and accept the notice. NAIS3 creates a dedicated API key on first activation and keeps it encrypted using the operating system's secure storage. Never use a NovelAI token as this key.
3. Wait for **Listening on this computer**. Leave all permissions off for the first connection check.
4. Choose your client and select **Copy configuration**. Merge the copied entry into your private client configuration. Keep other servers intact.

**The clipboard and copied configuration contain the actual API key.** Do not commit it, paste it into chat or share it in a screenshot. All clients using this key share the same permissions, MCP jobs and limits. Use only clients you trust.

## Connect a client

The examples use `YOUR_NAIS3_KEY` as a placeholder. The app fills in your key and selected port when you copy the configuration. Use Streamable HTTP with the `Authorization` header on every request. The endpoint does not provide an OAuth sign-in flow.

### Claude Code

The copied JSON uses the `mcpServers` wrapper. For a private local project, merge the entry into an untracked `.mcp.json` at the project root. In a shared repository, keep the literal key out of the project. [Claude Code](https://code.claude.com/docs/en/mcp) also supports environment variable expansion in headers, for example `Bearer ${NAIS3_MCP_KEY}` when the variable is available to the client.

```json
{
  "mcpServers": {
    "nais3": {
      "type": "http",
      "url": "http://127.0.0.1:17321/mcp",
      "headers": { "Authorization": "Bearer YOUR_NAIS3_KEY" }
    }
  }
}
```

### Codex

Merge the copied TOML into your user configuration, normally ~/.codex/config.toml. If the section already exists, update it in place. See the [Codex configuration reference](https://developers.openai.com/codex/config-reference/).

```toml
[mcp_servers.nais3]
url = "http://127.0.0.1:17321/mcp"
http_headers = { Authorization = "Bearer YOUR_NAIS3_KEY" }
```

To keep the key out of the file, replace the `http_headers` line with `bearer_token_env_var = "NAIS3_MCP_KEY"` and supply the raw key in that environment variable when starting Codex.

### Cursor

Merge the copied JSON into your private user-level MCP configuration, normally ~/.cursor/mcp.json. See the [client configuration guide](https://cursor.com/docs/context/mcp).

```json
{
  "mcpServers": {
    "nais3": {
      "url": "http://127.0.0.1:17321/mcp",
      "headers": { "Authorization": "Bearer YOUR_NAIS3_KEY" }
    }
  }
}
```

## Verify the connection without generating an image

Reload the client and ask it to call `nais3`'s `get_status` tool. You should see `generation`, `images` and `paid` set to `false` on a new setup. This check does not send a generation request. In NAIS3, refresh **Recent calls** to confirm the call arrived.

## Choose permissions

Only the user can change permissions in **Settings → MCP**. Refresh the client's tool list or reconnect after a change. NAIS3 checks permissions on each call even if the client cached an older tool list.

| Permission             | Effect                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Generate images        | Submit, inspect and cancel MCP jobs. Turning this off stops active MCP jobs.                                                                                      |
| Share generated images | Allow a client to retrieve images from MCP jobs that finish while sharing is enabled. Requires separate consent. Turning it off clears the shareable image cache. |
| Allow paid generation  | Permit jobs with a positive estimated Anlas cost, subject to a positive daily budget and the app's existing Anlas protections.                                    |

No tool can browse your gallery, read local files, access saved characters, fragments, scenes or references, change settings, or retrieve account credentials or balances. MCP jobs use their own generation parameters. Active references and saved fragment names are not applied. The normal desktop history and auto-save settings still apply.

## Generate and review an image

Configure your NovelAI account in NAIS3 before generating. For a first trial, enable **Generate images** and leave paid generation off. Enable **Share generated images** only if you want the client to inspect the result.

1. Call `estimate_cost` with the desired model, dimensions, steps and count. Check `blocked` and `estimated_anlas`. An estimate does not reserve funds.
2. Call `generate_image` with the same parameters and a prompt. For example, the following tool arguments request one image.

```json
{
  "prompt": "a lighthouse in fog, watercolor, soft morning light",
  "negative_prompt": "blurry",
  "model": "nai-diffusion-4-5-full",
  "width": 832,
  "height": 1216,
  "steps": 23,
  "seed": 12345,
  "count": 1,
  "idempotency_key": "lighthouse-first-pass"
}
```

3. Use each returned job ID with `get_generation` and wait a few seconds between checks. Stop on `done`, `failed` or `cancelled`.
4. If `image_available` is true, call `get_image` with the job ID. An image-capable client can inspect the preview and suggest changes.
5. To compare one revision, reuse the seed, change the prompt and give the new submission a different idempotency key. Set a clear stopping point for the agent.

For example, ask the agent to “Generate one lighthouse illustration only if the estimate is zero Anlas. Review the preview, then make at most one revision with the same seed to improve the silhouette. Stop if either request is blocked.”

## Tool reference

| Tool                | Arguments and result                                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_status`        | No arguments. Returns MCP permissions and limits.                                                                                                                             |
| `list_models`       | No arguments. Returns supported model IDs, the default model and pixel limit.                                                                                                 |
| `estimate_cost`     | Optional `model`, `width`, `height`, `steps`, `count`. Returns a batch estimate and whether current limits block it.                                                          |
| `generate_image`    | Requires `prompt`. Accepts the estimate fields plus `negative_prompt`, `seed`, `cfg_scale`, `quality_toggle` and `idempotency_key`. Returns `job_ids`.                        |
| `get_generation`    | Requires `job_id`. Returns status, seed, dimensions, model and image availability.                                                                                            |
| `get_queue`         | No arguments. Lists pending and running MCP jobs only.                                                                                                                        |
| `cancel_generation` | Requires `job_id`. Requests cancellation of one active MCP job.                                                                                                               |
| `get_image`         | Requires `job_id`. Optional `size` is `thumbnail` (256 px), `preview` (default, 1024 px) or `original` (full dimensions). Returns a PNG re-encoded without embedded metadata. |

Dimensions must be multiples of 64 from 64 to 3072, with at most 3,145,728 pixels. Defaults are 832 × 1216, V5 Curated, 23 steps, guidance 7, quality tags on and one image. V5 Full Medium uses 14 steps. Omitting the seed picks a random starting seed. A batch increments it for each image.

## Limits and retention

- Defaults allow 4 images per request, 10 active jobs including pending jobs, 60 attempts per local clock hour, 200 per local calendar day and 0 estimated Anlas per day.
- NAIS3 rechecks the cost before dispatch. Counters persist across restarts and include failed attempts after dispatch. They measure estimates, not actual charges. Cancellation cannot undo a request already sent to NovelAI.
- On a lost response, repeat the same arguments and idempotency key. Only the most recent 1,000 keys in the current server run are remembered. Check the app before retrying after a restart.
- The desktop queue keeps the last 50 completed jobs across all sources. Shareable images are held in memory for at most 20 recent results and 64 MiB. Older jobs or images can expire sooner. The server cannot recover them from history.
- **Recent calls** keeps up to 50 tool events in memory, including the time, tool, outcome and applicable batch size and estimate. It does not store prompt text, image data or keys. Client logs are separate.
- **Stop all MCP jobs** requests cancellation of active MCP work. Turn off the server to prevent further calls. Changing the port, disabling the server or regenerating the key stops MCP jobs and clears access to previous results.

## Troubleshooting

| Symptom                     | What to check                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Connection refused          | Keep NAIS3 Desktop running. Check the listening status, port and exact URL. The client must run on the same host.                 |
| HTTP 401                    | Copy the current configuration again. **Regenerate key** invalidates the old key immediately. Update every client after rotation. |
| HTTP 403                    | Use the exact loopback address. The server rejects other hosts and foreign browser origins.                                       |
| HTTP 405 in a browser       | Opening the URL sends a GET request. Use an MCP client that sends JSON-RPC over HTTP POST.                                        |
| Secure storage unavailable  | Unlock the OS keychain or configure a supported secret store. NAIS3 will not save a plaintext fallback.                           |
| Missing tool or blocked job | Check permissions, account status, the desktop Anlas guard and the MCP limits. Refresh the client's tool list.                    |
| Image unavailable           | Enable sharing before the job finishes. Check that the job is done and the result has not expired.                                |

Turning the server off and on or restarting the app preserves its key. If a key is exposed, regenerate it and remove any shared copies.
