import worker from './worker.js';

export default {
  fetch(request, env, ctx) {
    return worker.handleFetch(request, env);
  },
  scheduled(controller, env, ctx) {
    ctx.waitUntil(worker.heartbeat(env));
  }
};
