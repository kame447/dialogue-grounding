// Capture the actual service-binding body separately from staged builders (a single turn can exercise both).
import * as worker from '../../../workers/tangram-experiment/src/participant-runtime.ts';
import { record } from './legacy-ports.ts';
export * from '../../../workers/tangram-experiment/src/participant-runtime.ts';

export const createWorkerParticipantRuntime: typeof worker.createWorkerParticipantRuntime = options => {
  const version = options.participantDialogueProfile?.match(/v\d+/u)?.[0];
  if (!version || !options.proxy) return worker.createWorkerParticipantRuntime(options);
  const proxy = new Proxy(options.proxy, {
    get(target, key) {
      const fn = Reflect.get(target, key);
      if (typeof fn !== 'function' || typeof key !== 'string' || !/^(?:participant(?:Usage)?(?:Chat|Choices|Generation))$/u.test(key))
        return fn;
      return (payload: object, ...rest: unknown[]) => {
        record(version, 'rpc_' + key, payload);
        return Reflect.apply(fn, target, [payload, ...rest]);
      };
    },
  });
  return worker.createWorkerParticipantRuntime({ ...options, proxy });
};
