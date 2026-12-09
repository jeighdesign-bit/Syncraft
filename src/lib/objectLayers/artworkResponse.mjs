export function artworkResponse(bytes, options) {
  // Stream downloads so full-size artwork and PSD files can exceed the
  // serverless buffered response limit.
  let offset = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      const chunk = bytes.subarray(offset, offset + 64 * 1024);
      offset += chunk.length;
      if (chunk.length) controller.enqueue(chunk);
      if (offset === bytes.length) controller.close();
    },
  }), options);
}
