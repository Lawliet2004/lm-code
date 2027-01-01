# Your own monitoring

LM Code can send numbers about answers to an OpenTelemetry receiver that you run. It is off until
you turn it on in **Settings → Maintenance → Diagnostics → Your own monitoring**.

To try it with Grafana on this computer:

```sh
docker run --rm -p 3000:3000 -p 4318:4318 grafana/otel-lgtm
```

Enter `http://localhost:4318` as the address and choose **Send a test**. Then look for the service
`lm-code` at `http://localhost:3000`.

| Sent | Name |
| --- | --- |
| Trace | `answer`: agent, model, duration, time to the first word, time in tools, tokens, worked or not |
| Metrics | `lmcode.answers`, `lmcode.tokens`, `lmcode.answer.duration` |

Text, file names, folders, thread names and error messages are never sent. A receiver on another
computer that needs a key has to use `https`. Offline mode allows only a receiver on this computer.
