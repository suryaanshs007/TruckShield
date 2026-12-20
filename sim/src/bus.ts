import mqtt, { type MqttClient } from 'mqtt';
import { CFG } from './config';

export function connect(clientId: string, opts: mqtt.IClientOptions = {}): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    const c = mqtt.connect(CFG.mqttUrl, { clientId, reconnectPeriod: 500, connectTimeout: 5000, ...opts });
    const t = setTimeout(() => reject(new Error(`MQTT connect timeout ${CFG.mqttUrl}`)), 15000);
    c.on('connect', () => noDelay(c));
    c.once('connect', () => { clearTimeout(t); resolve(c); });
    c.on('error', (e) => console.error(`[${clientId}] mqtt error`, e.message));
  });
}

export function pubJson(c: MqttClient, topic: string, obj: unknown, opts: mqtt.IClientPublishOptions = {}) {
  c.publish(topic, JSON.stringify(obj), opts);
}

export function log(tag: string, ...a: unknown[]) {
  console.log(`${new Date().toISOString().slice(11, 23)} [${tag}]`, ...a);
}

/** Disable Nagle on the client socket: lockstep ticks are bursts of tiny packets on localhost. */
export function noDelay(c: MqttClient) {
  try { (c as any).stream?.setNoDelay?.(true); } catch { /* not a TCP stream */ }
}
