/** 引擎入口(standalone / tui)的第一条 import:赶在任何请求之前装上,原因见 ../contracts/socketTos.ts。 */
import { Socket } from 'node:net';
import { guardSocketTos } from '../contracts/socketTos.js';

guardSocketTos(Socket.prototype);
