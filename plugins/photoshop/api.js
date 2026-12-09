const { origin } = require('./config');
const prefix = '/api/adobe/v1/';
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function imageData(bytes, type = 'image/png') {
  const view = new Uint8Array(bytes);
  let content = '';
  for (let start = 0; start < view.length; start += 12_288) {
    const end = Math.min(view.length, start + 12_288);
    for (let i = start; i < end; i += 3) {
      const a = view[i], b = view[i + 1] || 0, c = view[i + 2] || 0;
      content += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)]
        + (i + 1 < end ? alphabet[((b & 15) << 2) | (c >> 6)] : '=')
        + (i + 2 < end ? alphabet[c & 63] : '=');
    }
  }
  return 'data:' + type + ';base64,' + content;
}

function identifier() {
  // Used for deduplication only. All credentials are generated on the server.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, symbol => {
    const n = Math.floor(Math.random() * 16);
    return (symbol === 'x' ? n : (n & 3) | 8).toString(16);
  });
}

function client(getToken, send = fetch) {
  async function request(path, body, bytes, token = getToken()) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await send(origin + prefix + path, {
        method: body ? 'POST' : 'GET', headers,
        ...(body && { body: JSON.stringify(body) }),
      });
    } catch {
      throw new Error('Could not reach Syncraft. Check your connection and try again.');
    }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw Object.assign(new Error(data.message || data.error || 'Syncraft could not finish the request.'), { status: response.status });
    }
    if (bytes) return response.arrayBuffer();
    return response.status === 204 ? null : response.json();
  }

  return {
    session: (action, token) => request('session', { action }, false, token),
    home: () => request('workspace'),
    view: id => request('workspace?id=' + encodeURIComponent(id)),
    action: (action, input) => request('workspace', { ...input, action }),
    asset: (project, kind, stage, edit) => request('asset?id=' + encodeURIComponent(project.id)
      + '&revision=' + encodeURIComponent(project.revision) + '&kind=' + encodeURIComponent(kind)
      + (stage ? '&stage=' + encodeURIComponent(stage) : '') + (edit ? '&edit=' + encodeURIComponent(edit) : ''), null, true),
    async upload(reference) {
      const data = await request('workspace', { action: 'upload', fileName: reference.name, contentType: reference.type, size: reference.bytes.byteLength });
      if (!/^https:\/\/[a-z0-9-]+\.r2\.cloudflarestorage\.com\//i.test(data.uploadUrl))
        throw new Error('Syncraft did not return a valid upload destination.');
      const response = await send(data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': reference.type }, body: reference.bytes });
      if (!response.ok) throw new Error('Could not upload the reference. Try again.');
      return data.publicUrl;
    },
  };
}

module.exports = { client, imageData, identifier };
