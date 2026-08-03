/* ====================================================================
 * TinyWSClient - a minimal RFC 6455 WebSocket CLIENT for Uno R4 WiFi
 * ====================================================================
 * Why this exists:
 *   The ArduinoWebsockets library (gilmaimon/ArduinoWebsockets) only
 *   ships network backends for ESP8266 / ESP32. It never learned about
 *   WiFiS3 (the Uno R4 WiFi's native stack), so `network::TcpServer`
 *   is never typedef'd for this board and the library fails to
 *   compile with:
 *     error: 'TcpServer' in namespace 'websockets::network' does not
 *     name a type
 *
 *   This header is a tiny, self-contained replacement built directly
 *   on WiFiS3's WiFiClient (which IS supported on this board). It
 *   supports exactly what the firmware needs:
 *     - connect(host, port, path)   -> does the HTTP Upgrade handshake
 *     - sendText(msg)               -> sends one masked text frame
 *     - poll()                      -> drains incoming frames, replies
 *                                       to pings, detects server close
 *     - connected()
 *
 *   It does NOT hand you incoming text/binary payloads (this sketch
 *   only streams outbound telemetry). If you later need to receive
 *   JSON commands from the relay, say so and this can be extended.
 * ================================================================== */

#pragma once
#include <WiFiS3.h>

class TinyWSClient {
public:
  // --- Handshake -----------------------------------------------------
  bool connect(const char* host, uint16_t port, const char* path = "/") {
    _connected = false;
    if (!_client.connect(host, port)) return false;

    _client.setTimeout(5000);

    uint8_t keyBytes[16];
    for (int i = 0; i < 16; i++) keyBytes[i] = (uint8_t)random(256);
    String key = base64Encode(keyBytes, 16);

    _client.print("GET "); _client.print(path); _client.print(" HTTP/1.1\r\n");
    _client.print("Host: "); _client.print(host); _client.print(":"); _client.print(port); _client.print("\r\n");
    _client.print("Upgrade: websocket\r\n");
    _client.print("Connection: Upgrade\r\n");
    _client.print("Sec-WebSocket-Key: "); _client.print(key); _client.print("\r\n");
    _client.print("Sec-WebSocket-Version: 13\r\n");
    _client.print("\r\n");

    if (!waitForBytes(1, 5000)) { _client.stop(); return false; }

    String statusLine = _client.readStringUntil('\n');
    bool ok = statusLine.indexOf("101") > 0;

    // Drain the rest of the response headers up to the blank line.
    while (true) {
      String line = _client.readStringUntil('\n');
      if (line.length() <= 1) break;          // just "\r" -> end of headers
      if (!_client.connected() && !_client.available()) break;
    }

    _connected = ok;
    if (!ok) _client.stop();
    return ok;
  }

  bool connected() {
    if (!_client.connected()) _connected = false;
    return _connected;
  }

  void stop() {
    _client.stop();
    _connected = false;
  }

  // --- Sending ---------------------------------------------------------
  bool sendText(const char* msg) {
    if (!connected()) return false;
    return sendFrame(0x1, (const uint8_t*)msg, strlen(msg));
  }

  // --- Keep-alive / incoming frame handling ----------------------------
  // Call every loop(). Discards data/binary/pong frames, answers pings,
  // and notices a server-initiated close.
  void poll() {
    if (!_client.connected()) { _connected = false; return; }

    while (_client.available() >= 2) {
      int b0 = _client.read();
      int b1 = _client.read();
      if (b0 < 0 || b1 < 0) { _connected = false; return; }

      uint8_t opcode = b0 & 0x0F;
      bool masked    = b1 & 0x80;
      uint64_t len   = b1 & 0x7F;

      if (len == 126) {
        if (!waitForBytes(2, 2000)) return;
        uint8_t ext[2] = { (uint8_t)_client.read(), (uint8_t)_client.read() };
        len = ((uint16_t)ext[0] << 8) | ext[1];
      } else if (len == 127) {
        if (!waitForBytes(8, 2000)) return;
        len = 0;
        for (int i = 0; i < 8; i++) len = (len << 8) | (uint8_t)_client.read();
      }

      uint8_t maskKey[4] = {0, 0, 0, 0};
      if (masked) {
        if (!waitForBytes(4, 2000)) return;
        for (int i = 0; i < 4; i++) maskKey[i] = (uint8_t)_client.read();
      }

      const size_t MAXECHO = 32;      // plenty for a ping payload
      uint8_t echoBuf[MAXECHO];
      size_t echoLen = 0;

      for (uint64_t i = 0; i < len; i++) {
        if (!waitForBytes(1, 2000)) return;
        uint8_t byte = (uint8_t)_client.read();
        if (masked) byte ^= maskKey[i % 4];
        if (opcode == 0x9 && echoLen < MAXECHO) echoBuf[echoLen++] = byte;  // ping payload
      }

      if (opcode == 0x9) {              // ping -> pong
        sendFrame(0xA, echoBuf, echoLen);
      } else if (opcode == 0x8) {       // close
        _client.stop();
        _connected = false;
        return;
      }
      // text (0x1) / binary (0x2) / pong (0xA): not needed for outbound telemetry
    }
  }

private:
  WiFiClient _client;
  bool _connected = false;

  bool waitForBytes(int n, unsigned long timeoutMs) {
    unsigned long start = millis();
    while (_client.available() < n) {
      if (!_client.connected()) return false;
      if (millis() - start > timeoutMs) return false;
      delay(1);
    }
    return true;
  }

  bool sendFrame(uint8_t opcode, const uint8_t* payload, size_t len) {
    uint8_t header[10];
    size_t hlen = 0;
    header[hlen++] = 0x80 | (opcode & 0x0F);   // FIN + opcode

    const uint8_t maskBit = 0x80;              // client frames MUST be masked
    if (len < 126) {
      header[hlen++] = maskBit | (uint8_t)len;
    } else if (len <= 0xFFFF) {
      header[hlen++] = maskBit | 126;
      header[hlen++] = (uint8_t)((len >> 8) & 0xFF);
      header[hlen++] = (uint8_t)(len & 0xFF);
    } else {
      return false;   // telemetry messages are always small; not needed
    }

    uint8_t mask[4];
    for (int i = 0; i < 4; i++) mask[i] = (uint8_t)random(256);
    memcpy(&header[hlen], mask, 4);
    hlen += 4;

    _client.write(header, hlen);

    uint8_t buf[64];
    size_t sent = 0;
    while (sent < len) {
      size_t chunk = min(sizeof(buf), len - sent);
      for (size_t i = 0; i < chunk; i++) buf[i] = payload[sent + i] ^ mask[(sent + i) % 4];
      _client.write(buf, chunk);
      sent += chunk;
    }
    return true;
  }

  String base64Encode(const uint8_t* data, size_t len) {
    static const char* tbl = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    String out;
    size_t i = 0;
    while (i + 3 <= len) {
      uint32_t n = ((uint32_t)data[i] << 16) | ((uint32_t)data[i + 1] << 8) | data[i + 2];
      out += tbl[(n >> 18) & 0x3F];
      out += tbl[(n >> 12) & 0x3F];
      out += tbl[(n >> 6) & 0x3F];
      out += tbl[n & 0x3F];
      i += 3;
    }
    size_t rem = len - i;
    if (rem == 1) {
      uint32_t n = ((uint32_t)data[i]) << 16;
      out += tbl[(n >> 18) & 0x3F];
      out += tbl[(n >> 12) & 0x3F];
      out += "==";
    } else if (rem == 2) {
      uint32_t n = ((uint32_t)data[i] << 16) | ((uint32_t)data[i + 1] << 8);
      out += tbl[(n >> 18) & 0x3F];
      out += tbl[(n >> 12) & 0x3F];
      out += tbl[(n >> 6) & 0x3F];
      out += "=";
    }
    return out;
  }
};