// Minimal allocation-free JSON writer (no ArduinoJson dependency in the core).
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <string.h>

namespace ts {

class JsonW {
 public:
  JsonW() { reset(); }
  void reset() { n_ = 0; buf_[0] = 0; first_ = true; ovf_ = false; put('{'); }
  JsonW& k(const char* key) {
    if (!first_) put(',');
    first_ = false;
    put('"'); puts_(key); put('"'); put(':');
    return *this;
  }
  JsonW& str(const char* key, const char* v) {
    k(key); put('"');
    for (const char* p = v; p && *p; ++p) {
      if (*p == '"' || *p == '\\') put('\\');
      if ((unsigned char)*p < 0x20) continue;
      put(*p);
    }
    put('"');
    return *this;
  }
  JsonW& num(const char* key, double v, int prec = 2) {
    k(key); char t[32]; snprintf(t, sizeof t, "%.*f", prec, v); puts_(t); return *this;
  }
  JsonW& i64(const char* key, long long v) {
    k(key); char t[24]; snprintf(t, sizeof t, "%lld", v); puts_(t); return *this;
  }
  JsonW& u32(const char* key, uint32_t v) { return i64(key, (long long)v); }
  JsonW& boolean(const char* key, bool v) { k(key); puts_(v ? "true" : "false"); return *this; }
  JsonW& hex32(const char* key, uint32_t v) {
    char t[12]; snprintf(t, sizeof t, "%08lx", (unsigned long)v); return str(key, t);
  }
  JsonW& raw(const char* key, const char* json) { k(key); puts_(json); return *this; }
  const char* done() { if (n_ < sizeof(buf_) - 1) { buf_[n_++] = '}'; buf_[n_] = 0; } return buf_; }
  bool overflow() const { return ovf_; }

 private:
  void put(char c) { if (n_ < sizeof(buf_) - 2) { buf_[n_++] = c; buf_[n_] = 0; } else ovf_ = true; }
  void puts_(const char* s) { while (*s) put(*s++); }
  char buf_[640];
  size_t n_;
  bool first_;
  bool ovf_;
};

}  // namespace ts
