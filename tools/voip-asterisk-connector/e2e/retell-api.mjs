// Stand-in for `POST /v2/register-phone-call`, from https://docs.retellai.com/api-references/register-phone-call.
// It checks what the real one requires and prints what it got, with the key replaced by whether it was right.
import http from 'node:http';

const KEY = 'Bearer key_e2e-only-0123456789';

http
  .createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { invalid: text };
    }
    const keyIsRight = req.headers.authorization === KEY;
    console.log(
      JSON.stringify({ request: `${req.method} ${req.url}`, type: req.headers['content-type'], keyIsRight, body }),
    );
    const status =
      req.method !== 'POST' || req.url !== '/v2/register-phone-call'
        ? 404
        : !keyIsRight
          ? 401
          : !body?.agent_id
            ? 400
            : 201;
    res.writeHead(status, { 'content-type': 'application/json' });
    const call = {
      call_type: 'phone_call',
      call_id: 'call_e2e0123456789abcdef',
      agent_id: body?.agent_id,
      call_status: 'registered',
    };
    res.end(JSON.stringify(status === 201 ? call : { status: 'error', message: 'refused' }));
  })
  .listen(8080);
