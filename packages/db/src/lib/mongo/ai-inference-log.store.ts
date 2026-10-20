import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createConnection, type Connection } from 'mongoose';

import {
  AiInferenceLogSchema,
  type AiInferenceLogRecord,
} from './ai-inference-log.schema';

/** Lazy, bounded connection: disabled AI must not connect to MongoDB. */
@Injectable()
export class AiInferenceLogStore implements OnModuleDestroy {
  private connection?: Connection;
  private ready?: Promise<Connection>;

  constructor(private readonly config: ConfigService) {}

  private connect(): Promise<Connection> {
    if (!this.ready) {
      const url = this.config.get<string>('MONGO_URL');
      if (!url) return Promise.reject(new Error('AI log store unavailable.'));
      const connection = createConnection(url, {
        serverSelectionTimeoutMS: 2000,
        connectTimeoutMS: 2000,
        socketTimeoutMS: 2000,
        waitQueueTimeoutMS: 2000,
        maxPoolSize: 3,
        bufferCommands: false,
      });
      this.connection = connection;
      this.ready = connection
        .asPromise()
        .then(async (connected) => {
          const model = connected.model('AiInferenceLog', AiInferenceLogSchema);
          await model.init();
          return connected;
        })
        .catch(async () => {
          await connection.close().catch(() => undefined);
          this.connection = undefined;
          this.ready = undefined;
          throw new Error('AI log store unavailable.');
        });
    }
    return this.ready;
  }

  async append(record: AiInferenceLogRecord): Promise<void> {
    const connection = await this.connect();
    // Append STARTED and FINISHED independently; never rewrite history.
    await connection.model('AiInferenceLog').create(record);
  }

  async onModuleDestroy(): Promise<void> {
    await this.connection?.close();
  }
}
