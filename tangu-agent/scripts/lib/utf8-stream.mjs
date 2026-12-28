/**
 * 把字节流(fetch 的 Response.body、ReadableStream,或任何产出 Uint8Array 的异步可迭代对象)按 UTF-8 解成文本,
 * 一条流只用一个解码器。
 *
 * 逐块各自 `Buffer.from(chunk).toString('utf8')` 时,一个多字节字符恰好跨在两块之间就会变成 U+FFFD ——
 * 台架抓到的系统提示、模型原话里的中文因此出现乱码。流式解码器把半个字符的字节留到下一块再解,流结束时冲出余下的字节。
 *
 * 消费方 `break` 出 `for await` 时,这里的生成器随之结束并关闭源迭代器,和直接遍历 body 一样会取消这条流。
 */
export async function* utf8Text(body) {
  // ignoreBOM:开头的 U+FEFF 原样保留,和原来的 Buffer#toString 一致(TextDecoder 缺省会把它吞掉)。
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  for await (const chunk of body) yield decoder.decode(chunk, { stream: true });
  const tail = decoder.decode();
  if (tail) yield tail;
}
