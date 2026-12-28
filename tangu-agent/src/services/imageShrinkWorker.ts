import { parentPort, workerData } from 'node:worker_threads';
import { fitImageForModel } from './imageShrink.js';

parentPort!.postMessage(fitImageForModel(Buffer.from(workerData)));
