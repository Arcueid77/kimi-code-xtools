import css from './styles.css';
import { disposeRuntime, installRuntime, runtimeState } from './runtime-bootstrap.mjs';

export const install = (boot) => installRuntime(window, { ...boot, runtime: true }, css);
export const dispose = () => disposeRuntime(window);
export const state = () => runtimeState(window);
