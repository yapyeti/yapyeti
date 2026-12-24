import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HOUR = 3_600_000;

/** The server of each library: what it does with the next connection, and what it got. */
const queue = vi.hoisted(() => ({
  answer: 'refuses' as 'refuses' | 'hangs' | 'works',
  attempts: 0,
  open: [] as any[],
  closed: 0,
  published: [] as string[],
}));

vi.mock('@api/server.module', () => ({}));
vi.mock('amqplib/callback_api', () => ({
  connect: (...args: any[]) => {
    const done = args.at(-1);
    queue.attempts++;
    if (queue.answer === 'refuses') return void setTimeout(() => done(new Error('ECONNREFUSED')), 1);
    const connection: any = new EventEmitter();
    const isHung = queue.answer === 'hangs';
    connection.close = () => void queue.closed++;
    connection.createChannel = (ready: any) => {
      if (isHung) return;
      const channel: any = new EventEmitter();
      Object.assign(channel, { assertExchange() {}, assertQueue() {}, bindQueue() {}, close() {} });
      channel.publish = (_exchange: string, _event: string, body: Buffer) => {
        if (connection.isDown) throw new Error('Channel closed');
        queue.published.push(JSON.parse(body.toString()).data.n);
      };
      ready(null, channel);
    };
    queue.open.push(connection);
    setTimeout(() => done(null, connection), 1);
  },
}));
vi.mock('kafkajs', () => ({
  Kafka: class {
    producer() {
      const producer: any = {
        connect: () => {
          queue.attempts++;
          if (queue.answer === 'refuses') return Promise.reject(new Error('ECONNREFUSED'));
          if (queue.answer === 'hangs') return new Promise(() => undefined);
          queue.open.push(producer);
          return Promise.resolve();
        },
        disconnect: async () => void queue.closed++,
        send: async ({ messages }: any) => {
          if (producer.isDown) throw new Error('disconnected');
          queue.published.push(JSON.parse(messages[0].value).data.n);
        },
      };
      return producer;
    }
  },
}));

import { KafkaController } from '@api/integrations/event/kafka/kafka.controller';
import { RabbitmqController } from '@api/integrations/event/rabbitmq/rabbitmq.controller';
import { configService } from '@config/env.config';

const unhandled = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  Object.assign(queue, { answer: 'refuses', attempts: 0, open: [], closed: 0, published: [] });
  const get = configService.get.bind(configService);
  vi.spyOn(configService, 'get').mockImplementation(((key: any) =>
    ['RABBITMQ', 'KAFKA'].includes(key)
      ? { ENABLED: true, URI: 'amqp://localhost', EXCHANGE_NAME: 'evolution', EVENTS: {} }
      : get(key)) as any);
  process.on('unhandledRejection', unhandled);
});
afterEach(() => {
  process.off('unhandledRejection', unhandled);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each([
  ['RabbitMQ', RabbitmqController, 'rabbitmq'],
  ['Kafka', KafkaController, 'kafka'],
] as const)('%s', (_name, Controller, table) => {
  let controller: any;
  const emit = (n: number) =>
    controller.emit({ instanceName: 'one', origin: 'test', event: 'messages.upsert', data: { n }, local: true });

  beforeEach(() => {
    const findUnique = async () => ({ enabled: true, events: ['MESSAGES_UPSERT'] });
    controller = new Controller(
      { [table]: { findUnique } } as any,
      { waInstances: { one: { instanceId: 'i' } } } as any,
    );
  });

  it('gets the events again after hours without answering, with no restart', async () => {
    void controller.init();
    await vi.advanceTimersByTimeAsync(6 * HOUR);
    // Every 160 seconds, not more often.
    expect(queue.attempts).toBeGreaterThan(100);
    expect(queue.attempts).toBeLessThan(150);
    expect(unhandled).not.toHaveBeenCalled();

    queue.answer = 'works';
    await vi.advanceTimersByTimeAsync(170_000);
    await emit(1);
    expect(queue.published).toEqual([1]);
    expect(queue.open).toHaveLength(1);
  });

  it('gets them again after a connection that never finished opening, which is closed', async () => {
    queue.answer = 'hangs';
    void controller.init();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(queue.attempts).toBeGreaterThan(5);
    if (table === 'rabbitmq') expect(queue.closed).toBeGreaterThan(5);

    queue.answer = 'works';
    await vi.advanceTimersByTimeAsync(300_000);
    await emit(2);
    expect(queue.published).toEqual([2]);
  });

  it('gets them again after a connection in use is lost, with only one open', async () => {
    queue.answer = 'works';
    void controller.init();
    await vi.advanceTimersByTimeAsync(10);
    await emit(3);
    const [first] = queue.open;
    first.isDown = true;
    first.emit?.('close');
    await emit(4);
    await vi.advanceTimersByTimeAsync(6000);
    // The first one still speaks: it is not in use, so nothing happens.
    first.emit?.('close');
    await vi.advanceTimersByTimeAsync(HOUR);
    await emit(5);
    expect(queue.published).toEqual([3, 5]);
    expect(queue.open).toHaveLength(2);
  });

  it('an event that comes while it connects for the first time does not open another connection', async () => {
    queue.answer = 'works';
    void controller.init();
    await emit(6);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(queue.open).toHaveLength(1);
  });
});
