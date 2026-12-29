/**
 * Zero-Dependency RFC 6455 WebSocket Frame Codec for Twilio ConversationRelay & Browser Clients
 * - Decodes masked (browser & Twilio RFC 6455 §5.1 client frames) and unmasked frames across TCP chunks
 * - Handles text (0x01), close (0x08), ping (0x09), and pong (0x0a) control frames
 * - Emits valid Twilio ConversationRelay response frames: { type: "text", token, last: true }
 */
import crypto from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function computeAcceptKey(secWebSocketKey) {
  return crypto.createHash('sha1').update(secWebSocketKey + WS_GUID).digest('base64');
}

export function encodeWsFrame({ opcode = 0x01, payload = Buffer.alloc(0), mask = false, maskingKey = null } = {}) {
  const rawPayload = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = rawPayload.length;
  const maskBit = mask ? 0x80 : 0x00;

  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | (opcode & 0x0f), maskBit | len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  if (!mask) {
    return Buffer.concat([header, rawPayload]);
  }

  const key = Buffer.isBuffer(maskingKey) && maskingKey.length === 4 ? maskingKey : crypto.randomBytes(4);
  const maskedPayload = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    maskedPayload[i] = rawPayload[i] ^ key[i % 4];
  }
  return Buffer.concat([header, key, maskedPayload]);
}

export function encodeWsTextFrame(text, { mask = false, maskingKey = null } = {}) {
  return encodeWsFrame({ opcode: 0x01, payload: Buffer.from(String(text), 'utf8'), mask, maskingKey });
}

export function encodeWsPingFrame(payload = Buffer.alloc(0), { mask = false, maskingKey = null } = {}) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  return encodeWsFrame({ opcode: 0x09, payload: buf, mask, maskingKey });
}

export function encodeWsPongFrame(pingPayload = Buffer.alloc(0)) {
  const buf = Buffer.isBuffer(pingPayload) ? pingPayload : Buffer.from(String(pingPayload), 'utf8');
  return encodeWsFrame({ opcode: 0x0a, payload: buf, mask: false });
}

export function encodeWsCloseFrame() {
  return Buffer.from([0x88, 0x00]);
}

export function decodeWsFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const byte1 = buffer[offset];
    const byte2 = buffer[offset + 1];
    const opcode = byte1 & 0x0f;
    const masked = (byte2 & 0x80) !== 0;
    let payloadLen = byte2 & 0x7f;
    let pos = offset + 2;

    if (payloadLen === 126) {
      if (pos + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (payloadLen === 127) {
      if (pos + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(pos));
      pos += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + payloadLen > buffer.length) break;

    const payload = Buffer.from(buffer.subarray(pos + maskLen, pos + maskLen + payloadLen));
    if (masked) {
      const mask = buffer.subarray(pos, pos + 4);
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= mask[i % 4];
      }
    }
    messages.push({
      opcode,
      masked,
      payload,
      text: opcode === 0x01 ? payload.toString('utf8') : '',
    });
    offset = pos + maskLen + payloadLen;
  }
  return { messages, remaining: buffer.subarray(offset) };
}
