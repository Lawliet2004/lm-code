# AI gateway

The gateway is part of the server. Applications and devices send requests to
it, and it forwards them to approved providers with credentials that never
leave the server. It is optional.

## Set it up

1. **AI Providers → Add provider**: format (OpenAI or Claude), address and
   credential. For a provider on your own network, add the host to
   `LMCODE_INTERNAL_HOSTS` on the server.
2. **Models → Add model**: the name people use, and the name at the provider.
3. **Integrations → Keys and tokens → Create**: a gateway key, optionally for
   one project.
4. Use the key:

```bash
curl https://<server>/gateway/v1/chat/completions \
  -H "Authorization: Bearer $LMCODE_GATEWAY_KEY" -H "Content-Type: application/json" \
  -d '{"model": "fast", "messages": [{"role": "user", "content": "Hello"}]}'
```

| Path | Format |
| --- | --- |
| `/gateway/v1/chat/completions`, `/responses`, `/embeddings` | OpenAI |
| `/gateway/v1/messages` | Claude. The key can be in `x-api-key` |
| `/gateway/v1/models` | Models the caller may use |

In LM Code, add the gateway as a custom API provider with the address
`https://<server>/gateway/v1`. To make it the only way, set
`providers.internalGateways` and `providers.requireGateway` in a policy.

## What happens to a request

1. The key is checked. It acts for its owner, and for its project if it has one.
2. The complete request is read, up to 64 MB.
3. Policies, content inspection and classification are applied. Nobody is there
   to answer, so *Ask* and *Confirm* count as a refusal.
4. The highest possible cost is reserved in all budgets.
5. The request is sent. The answer streams back unchanged.
6. Tokens and cost are recorded, also when the client disconnects.

Tool calls, structured outputs, images and provider options pass through. The
gateway changes only the model name, a missing or too high output limit, and
redacted text.

Errors have the format of the client's library, so SDKs show them correctly.
`x-request-id` connects an answer with its audit event.

## Failures

- A request is repeated only if the connection failed, or if the provider
  answered that it is overloaded (429, 502, 503, 504, 529). The number of
  repeats is a setting of the provider. After a timeout the request is not
  repeated, because the provider could already be working on it.
- Another model answers only if you set a **fallback** for the model **and**
  a policy sets `providers.fallback` to `allow`. The other model passes all
  checks on its own, and the answer has the header `x-lmcode-fallback`.
- Providers are checked every five minutes. The console shows their state,
  latency and failures.

## Limits

- Model output is not inspected.
- An image behind a web address is fetched by the provider. The gateway does
  not see it and treats it as uninspectable.
- Stored and background responses are refused, because everyone who shares the
  credential could read them.
- The limit of 240 requests per minute and person counts for each server
  process.
