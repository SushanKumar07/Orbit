#include "config.h"
/* ====================================================================
 * ORBIT firmware - Arduino Uno R4 WiFi + MPU6050 (clone-safe)
 * ====================================================================
 *
 * WHAT THIS DOES
 * --------------
 *  - Talks to the MPU6050 with raw Wire.h I2C reads/writes. There is
 *    no WHO_AM_I check, so clone MPU6050s work fine.
 *  - Calibrates gyro bias at startup (device must be STILL for ~2 s).
 *  - Computes pitch/roll with a complementary filter (98% gyro +
 *    2% accelerometer) and yaw by pure gyro integration.
 *  - Drift reduction: gyro deadband, zero-velocity yaw lock, adaptive
 *    filter weight, and an accelerometer-magnitude gate. Place the
 *    sensor back at rest and pitch/roll settle to true level while
 *    yaw freezes until the device moves again.
 *  - Streams JSON at ~28 Hz over WebSocket using TinyWSClient.h
 *    (a small RFC 6455 client built directly on WiFiS3's WiFiClient).
 *    Put TinyWSClient.h in the same sketch folder as this .ino.
 *
 * LIBRARIES
 * ---------
 *   - WiFiS3 comes with the "Arduino Uno R4 Boards" package.
 *   - No external WebSocket library is needed.
 *
 * WIRING (GY-521 / clone breakout)
 * --------------------------------
 *   MPU6050 VCC  -> Arduino 5V   (3.3 V only if the module has no
 *                                  regulator / level shifter)
 *   MPU6050 GND  -> Arduino GND
 *   MPU6050 SCL  -> Arduino A5
 *   MPU6050 SDA  -> Arduino A4
 *   MPU6050 AD0  -> GND           -> I2C address 0x68
 *
 * BEFORE UPLOADING
 * ----------------
 *   1. Fill in WIFI_SSID / WIFI_PASS in config.h.
 *   2. Point WS_HOST at your local bridge's LAN IP (2.4 GHz WiFi).
 *   3. If the I2C scan reports 0x69 instead of 0x68, change MPU_ADDR.
 *
 * SERIAL COMMANDS (type in the Serial Monitor)
 * ---------------------------------------------
 *   T  -> tare / zero: current orientation becomes 0,0,0
 *   G  -> print the gyro bias values captured at startup
 * ================================================================== */

#include "TinyWSClient.h"
#include <WiFiS3.h>
#include <Wire.h>
#include <math.h>

#ifndef RAD_TO_DEG
#define RAD_TO_DEG (180.0 / PI)
#endif

/* ------------------------------------------------------------------
 * CONFIG - CHANGE THESE
 * ---------------------------------------------------------------- */
const char* WIFI_SSID       = ORBIT_WIFI_SSID;
const char* WIFI_PASS       = ORBIT_WIFI_PASS;
const char* WS_HOST         = ORBIT_WS_HOST;   // configured in config.h
const uint16_t WS_PORT      = 8080;
const unsigned long WS_SEND_MS     = 35;     // ~28.5 Hz stream
const unsigned long SERIAL_SEND_MS = 150;    // serial debug ~6.6 Hz

/* ------------------------------------------------------------------
 * MPU6050 - raw register map (NO WHO_AM_I anywhere)
 * ---------------------------------------------------------------- */
const uint8_t MPU_ADDR         = 0x68;   // 0x69 if AD0 is tied HIGH
const uint8_t REG_PWR_MGMT_1   = 0x6B;   // wake + clock source
const uint8_t REG_SMPLRT_DIV   = 0x19;   // sample rate divider
const uint8_t REG_CONFIG       = 0x1A;   // DLPF
const uint8_t REG_GYRO_CONFIG  = 0x1B;   // gyro full-scale range
const uint8_t REG_ACCEL_CONFIG = 0x1C;   // accel full-scale range
const uint8_t REG_ACCEL_XOUT_H = 0x3B;   // 6 bytes: ax, ay, az
const uint8_t REG_GYRO_XOUT_H  = 0x43;   // 6 bytes: gx, gy, gz

const float GYRO_SCALE  = 131.0f;    // LSB per deg/s  at +-250 deg/s
const float ACCEL_SCALE = 16384.0f;  // LSB per g       at +-2 g

const float ALPHA = 0.98f;           // complementary-filter weight (moving)

/* Drift-reduction tuning */
const float GYRO_DEADBAND  = 0.35f;  // deg/s: below this, gyro = 0 (kills micro-drift)
const float STILL_GYRO_MAX = 0.60f;  // deg/s: all axes below this = "still"
const int   STILL_MS       = 800;    // hold still this long -> yaw lock
const float ACCEL_MIN_G    = 0.85f;  // trust accelerometer only inside this
const float ACCEL_MAX_G    = 1.15f;  //   1 g band (rejects vibration/shake)

/* ------------------------------------------------------------------
 * State
 * ---------------------------------------------------------------- */
TinyWSClient ws;

float ax = 0, ay = 0, az = 0;        // accel, in g
float gx = 0, gy = 0, gz = 0;        // gyro, in deg/s (bias-corrected)
float accPitch = 0, accRoll = 0;     // accelerometer-only angles, deg
float pitch = 0, roll = 0, yaw = 0;  // fused attitude, deg
float offPitch = 0, offRoll = 0, offYaw = 0;  // tare offsets, deg
float gyBiasX = 0, gyBiasY = 0, gyBiasZ = 0;  // gyro bias, deg/s

// Drift-reduction state
float accelMag = 1.0f;          // magnitude of the accelerometer vector (g)
bool  yawLocked = false;        // true while the sensor is verified still
unsigned long stillStartMs = 0; // millis() when stillness began

/* ------------------------------------------------------------------
 * Low-level I2C helpers
 * ---------------------------------------------------------------- */
bool writeReg(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;   // 0 means ACK
}

bool readBytes(uint8_t reg, uint8_t count, uint8_t* dest) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission() != 0) return false;  // no ACK -> sensor missing

  Wire.requestFrom((uint8_t)MPU_ADDR, count);
  for (uint8_t i = 0; i < count; i++) {
    if (!Wire.available()) return false;
    dest[i] = Wire.read();
  }
  return true;
}

void scanI2C() {
  Serial.println("[I2C] Scanning addresses 1..127 ...");
  for (uint8_t addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      Serial.print("[I2C] device found at 0x");
      if (addr < 0x10) Serial.print('0');
      Serial.println(addr, HEX);
    }
  }
}

void readMPU() {
  uint8_t buf[6];

  if (readBytes(REG_ACCEL_XOUT_H, 6, buf)) {
    int16_t axRaw = (int16_t)((buf[0] << 8) | buf[1]);
    int16_t ayRaw = (int16_t)((buf[2] << 8) | buf[3]);
    int16_t azRaw = (int16_t)((buf[4] << 8) | buf[5]);
    ax = axRaw / ACCEL_SCALE;
    ay = ayRaw / ACCEL_SCALE;
    az = azRaw / ACCEL_SCALE;
  }

  if (readBytes(REG_GYRO_XOUT_H, 6, buf)) {
    int16_t gxRaw = (int16_t)((buf[0] << 8) | buf[1]);
    int16_t gyRaw = (int16_t)((buf[2] << 8) | buf[3]);
    int16_t gzRaw = (int16_t)((buf[4] << 8) | buf[5]);
    gx = gxRaw / GYRO_SCALE - gyBiasX;
    gy = gyRaw / GYRO_SCALE - gyBiasY;
    gz = gzRaw / GYRO_SCALE - gyBiasZ;
  }
}

void computeAccelAngles() {
  accPitch = atan2f(-ax, sqrtf(ay * ay + az * az)) * RAD_TO_DEG;
  accRoll  = atan2f( ay, sqrtf(ax * ax + az * az)) * RAD_TO_DEG;
}

void calibrateGyro() {
  Serial.println("[CAL] Keep the sensor COMPLETELY STILL for ~2 s...");
  const int N = 500;
  long sx = 0, sy = 0, sz = 0;
  uint8_t buf[6];

  for (int i = 0; i < N; i++) {
    if (readBytes(REG_GYRO_XOUT_H, 6, buf)) {
      int16_t gxRaw = (int16_t)((buf[0] << 8) | buf[1]);
      int16_t gyRaw = (int16_t)((buf[2] << 8) | buf[3]);
      int16_t gzRaw = (int16_t)((buf[4] << 8) | buf[5]);
      sx += gxRaw; sy += gyRaw; sz += gzRaw;
    }
    delay(4);
    if (i % 100 == 0) Serial.print('.');
  }
  Serial.println();

  gyBiasX = (float)sx / N / GYRO_SCALE;
  gyBiasY = (float)sy / N / GYRO_SCALE;
  gyBiasZ = (float)sz / N / GYRO_SCALE;

  Serial.print("[CAL] gyro bias (deg/s)  X:");
  Serial.print(gyBiasX, 3);
  Serial.print("  Y:");
  Serial.print(gyBiasY, 3);
  Serial.print("  Z:");
  Serial.println(gyBiasZ, 3);
}

bool mpuBegin() {
  // Wake the chip from sleep, keep the internal 8 MHz clock.
  // Clone-friendly: nothing here depends on WHO_AM_I.
  if (!writeReg(REG_PWR_MGMT_1, 0x00)) return false;

  // Sample rate = 1 kHz / (1 + SMPLRT_DIV), DLPF ~44 Hz
  writeReg(REG_SMPLRT_DIV, 0x00);
  writeReg(REG_CONFIG, 0x03);
  writeReg(REG_GYRO_CONFIG, 0x00);    // +-250 deg/s
  writeReg(REG_ACCEL_CONFIG, 0x00);   // +-2 g
  delay(100);

  // One real read to make sure we can actually fetch samples.
  uint8_t buf[6];
  return readBytes(REG_ACCEL_XOUT_H, 6, buf);
}

/* ------------------------------------------------------------------
 * WiFi
 * ---------------------------------------------------------------- */
bool connectWiFi() {
  Serial.print("[WIFI] Connecting to ");
  Serial.print(WIFI_SSID);
  Serial.println(" ...");

  WiFi.begin(WIFI_SSID, WIFI_PASS);
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000UL) {
    delay(500);
    Serial.print('.');
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[WIFI] Connected - IP: ");
    Serial.println(WiFi.localIP());
    return true;
  }
  Serial.println("[WIFI] FAILED. Check SSID/password and that the AP is 2.4 GHz.");
  return false;
}

/* ------------------------------------------------------------------
 * WebSocket
 * ---------------------------------------------------------------- */
void connectWS() {
  Serial.print("[WS ] Connecting to ws://");
  Serial.print(WS_HOST);
  Serial.print(":");
  Serial.print(WS_PORT);
  Serial.print(" ... ");
  if (ws.connect(WS_HOST, WS_PORT, "/")) {
    Serial.println("connected");
  } else {
    Serial.println("FAILED - is the relay running + firewall open?");
  }
}

/* ------------------------------------------------------------------
 * Serial commands
 * ---------------------------------------------------------------- */
void handleSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == 'T' || c == 't') {
      offPitch = pitch; offRoll = roll; offYaw = yaw;
      Serial.println("[CMD] Tare -> current orientation is now 0,0,0");
    } else if (c == 'G' || c == 'g') {
      Serial.print("[CMD] gyro bias X:");
      Serial.print(gyBiasX, 3);
      Serial.print(" Y:");
      Serial.print(gyBiasY, 3);
      Serial.print(" Z:");
      Serial.println(gyBiasZ, 3);
    }
  }
}

/* ------------------------------------------------------------------
 * Setup
 * ---------------------------------------------------------------- */
void setup() {
  Serial.begin(115200);
  delay(100);

  randomSeed(analogRead(A1));         // seed for WebSocket frame masking

  Wire.begin();                       // SDA=A4, SCL=A5 on Uno R4 WiFi
  // Wire.setClock(400000);           // optional; only if clone handles fast I2C

  scanI2C();

  if (!mpuBegin()) {
    Serial.println("[MPU] FAILED - no ACK at 0x68.");
    Serial.println("      Check wiring. If the scan found 0x69, change MPU_ADDR.");
    while (1) delay(1000);
  }
  Serial.println("[MPU] OK - raw I2C reads work (no WHO_AM_I check)");

  calibrateGyro();

  // Seed the filter with the accelerometer's absolute orientation.
  readMPU();
  computeAccelAngles();
  pitch = accPitch;
  roll  = accRoll;
  yaw   = 0.0f;

  connectWiFi();
  connectWS();

  Serial.println("[SYS] Looping - sensor keeps working even if WS is OFF.");
  Serial.println("[SYS] Type T (tare) or G (gyro bias) in the Serial Monitor.");
}

/* ------------------------------------------------------------------
 * Main loop
 * ---------------------------------------------------------------- */
void loop() {
  static uint32_t prevMicros = micros();
  static unsigned long lastWs = 0, lastSerial = 0, lastWsTry = 0;

  /* -------- sensor: sample + complementary filter (every loop) -------- */
  uint32_t now = micros();
  float dt = (float)(now - prevMicros) / 1000000.0f;
  prevMicros = now;
  if (dt < 0.0005f) dt = 0.0005f;   // clamp: no insane spikes
  if (dt > 0.05f)   dt = 0.05f;

  readMPU();
  computeAccelAngles();

  /* ---- Drift reduction ----
   * 1) Deadband: readings under GYRO_DEADBAND are dropped entirely, so
   *    idle micro-jitter never accumulates.
   * 2) Zero-velocity yaw lock: once the device has been still for
   *    STILL_MS, yaw integration freezes. Yaw can no longer wander
   *    while the sensor sits on the bench.
   * 3) Adaptive complement: when still we trust the accelerometer more
   *    (pull pitch/roll back to the true gravity vector). If accel
   *    magnitude leaves the 1 g band (vibration, fast moves) we trust
   *    gyro only, so shaking can't corrupt the tilt estimate.
   * ---------------------------------------------------------------- */
  accelMag = sqrtf(ax * ax + ay * ay + az * az);

  float gxUse = (fabsf(gx) > GYRO_DEADBAND) ? gx : 0.0f;
  float gyUse = (fabsf(gy) > GYRO_DEADBAND) ? gy : 0.0f;
  float gzUse = (fabsf(gz) > GYRO_DEADBAND) ? gz : 0.0f;

  // Stillness detector -> freezes yaw while the sensor is at rest.
  if (fabsf(gxUse) < STILL_GYRO_MAX &&
      fabsf(gyUse) < STILL_GYRO_MAX &&
      fabsf(gzUse) < STILL_GYRO_MAX) {
    if (stillStartMs == 0) stillStartMs = millis();
  } else {
    stillStartMs = 0;
  }
  yawLocked = (stillStartMs != 0) &&
              (millis() - stillStartMs >= (unsigned long)STILL_MS);

  // Adaptive complement weight.
  float thisAlpha = ALPHA;
  if (accelMag >= ACCEL_MIN_G && accelMag <= ACCEL_MAX_G) {
    if (yawLocked) thisAlpha = 0.985f;   // still -> accel corrects drift
  } else {
    thisAlpha = 1.0f;                    // vibration -> gyro only
  }

  // Complementary filter: gyro integration fused with absolute accel tilt.
  pitch = thisAlpha * (pitch + gyUse * dt) + (1.0f - thisAlpha) * accPitch;
  roll  = thisAlpha * (roll  + gxUse * dt) + (1.0f - thisAlpha) * accRoll;

  // Yaw: gyro integration only - frozen while the device is verified still.
  if (!yawLocked) yaw += gzUse * dt;

  // Keep yaw tidy in [-180, +180)
  if (yaw > 180.0f)  yaw -= 360.0f;
  if (yaw < -180.0f) yaw += 360.0f;

  /* -------- WebSocket: keep alive + reconnect -------- */
  ws.poll();

  if (!ws.connected() && WiFi.status() == WL_CONNECTED) {
    if (millis() - lastWsTry > 5000UL) {
      lastWsTry = millis();
      connectWS();
    }
  }

  /* -------- timed sends -------- */
  unsigned long ms = millis();

  if (ws.connected() && (ms - lastWs >= WS_SEND_MS)) {
    lastWs = ms;

    char msg[200];
    snprintf(msg, sizeof(msg),
             "{\"t\":%lu,\"pitch\":%.2f,\"roll\":%.2f,\"yaw\":%.2f,"
             "\"ax\":%.2f,\"ay\":%.2f,\"az\":%.2f,"
             "\"gx\":%.2f,\"gy\":%.2f,\"gz\":%.2f,"
             "\"accPitch\":%.2f,\"accRoll\":%.2f}",
             ms,
             pitch - offPitch, roll - offRoll, yaw - offYaw,
             ax, ay, az,
             gx, gy, gz,
             accPitch, accRoll);
    ws.sendText(msg);
  }

  if (ms - lastSerial >= SERIAL_SEND_MS) {
    lastSerial = ms;

    Serial.print("[FILT] P:");
    Serial.print(pitch - offPitch, 2);
    Serial.print("  R:");
    Serial.print(roll - offRoll, 2);
    Serial.print("  Y:");
    Serial.print(yaw - offYaw, 2);
    Serial.print("   | accP:");
    Serial.print(accPitch, 2);
    Serial.print("  accR:");
    Serial.print(accRoll, 2);
    Serial.print("   | gyro deg/s gx:");
    Serial.print(gx, 2);
    Serial.print(" gy:");
    Serial.print(gy, 2);
    Serial.print(" gz:");
    Serial.print(gz, 2);
    Serial.print("   | dt:");
    Serial.print(dt * 1000.0f, 1);
    Serial.print(" ms");
    if (yawLocked) Serial.print("  [YAW LOCKED]");
    Serial.print("  |a|:");
    Serial.print(accelMag, 2);
    Serial.print("  WS:");
    Serial.println(ws.connected() ? "ON" : "OFF");
  }

  handleSerial();
}
