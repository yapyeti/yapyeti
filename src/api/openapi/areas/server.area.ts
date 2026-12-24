import { Area } from '../description';

export const serverArea: Area = {
  name: 'Server',
  description: 'The server as a whole.',
  routes: {
    'GET /': {
      summary: 'Check that the server answers',
      access: 'Open to anyone.',
      returns: 'A welcome message, the version of the server and the version of WhatsApp Web it uses.',
    },
    'POST /verify-creds': {
      summary: 'Check the global key',
      returns: 'The key is valid. Also gives the settings of the Meta app, if the server has one.',
    },
    'GET /metrics': {
      summary: 'Metrics for Prometheus',
      details: 'Only there with `PROMETHEUS_METRICS=true`.',
      access:
        'Does not take the `apikey` header. It asks for the user and password of `METRICS_USER` and `METRICS_PASSWORD` (HTTP Basic) unless `METRICS_AUTH_REQUIRED` is `false`, and only answers to the addresses of `METRICS_ALLOWED_IPS`, if set.',
      returns: 'Plain text in the Prometheus format: instances and their state.',
      errors: { 401: 'Wrong user or password.', 403: 'The address of the caller is not allowed.' },
    },
  },
};
