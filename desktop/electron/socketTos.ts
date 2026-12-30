/** 主进程的第一条 import:赶在任何请求之前装上,原因见 tangu-agent/src/contracts/socketTos.ts。 */
import { Socket } from 'node:net'
import { guardSocketTos, type TosSocket } from '../../tangu-agent/src/contracts/socketTos'

guardSocketTos(Socket.prototype as TosSocket)
