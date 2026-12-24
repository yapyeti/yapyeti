// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
/**
 * ┌──────────────────────────────────────────────────────────────────────────────┐
 * │ @author jrCleber                                                             │
 * │ @filename use-multi-file-auth-state-provider-files.ts                              │
 * │ Developed by: Cleber Wilson                                                  │
 * │ Creation date: May 31, 2024                                                 │
 * │ Contact: contato@codechat.dev                                                │
 * ├──────────────────────────────────────────────────────────────────────────────┤
 * │ @copyright © Cleber Wilson 2023. All rights reserved.                        │
 * │ Licensed under the Apache License, Version 2.0                               │
 * │                                                                              │
 * │  @license "https://github.com/code-chat-br/whatsapp-api/blob/main/LICENSE"   │
 * │                                                                              │
 * │ You may not use this file except in compliance with the License.             │
 * │ You may obtain a copy of the License at                                      │
 * │                                                                              │
 * │    http://www.apache.org/licenses/LICENSE-2.0                                │
 * │                                                                              │
 * │ Unless required by applicable law or agreed to in writing, software          │
 * │ distributed under the License is distributed on an "AS IS" BASIS,            │
 * │ WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.     │
 * │                                                                              │
 * │ See the License for the specific language governing permissions and          │
 * │ limitations under the License.                                               │
 * │                                                                              │
 * │ @type {AuthState}                                                            │
 * │ @function useMultiFileAuthStateRedisDb                                       │
 * │ @returns {Promise<AuthState>}                                                │
 * ├──────────────────────────────────────────────────────────────────────────────┤
 * │ @important                                                                   │
 * │ For any future changes to the code in this file, it is recommended to        │
 * │ contain, together with the modification, the information of the developer    │
 * │ who changed it and the date of modification.                                 │
 * └──────────────────────────────────────────────────────────────────────────────┘
 */

import { shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';
import { BOOT_ANSWER_MS, ProviderFiles } from '@api/provider/sessions';
import { Logger } from '@config/logger.config';
import { keysStored, storedFirst } from '@utils/auth-state-writes';
import { AuthenticationCreds, AuthenticationState, BufferJSON, initAuthCreds, proto, SignalDataTypeMap } from 'baileys';
import { isNotEmpty } from 'class-validator';

export type AuthState = {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  removeCreds: () => Promise<void>;
};

export class AuthStateProvider {
  constructor(private readonly providerFiles: ProviderFiles) {}

  private readonly logger = new Logger('AuthStateProvider');

  public async authStateProvider(instance: string): Promise<AuthState> {
    const [, error] = await this.providerFiles.create(instance);
    if (error) {
      // Nobody said that there is no session: whoever asked has to try again.
      // The API answers with what is thrown: the address of the server stays in the log.
      const reason = 'Session not opened on the file server';
      this.logger.error(`${reason}: ${shortErrorReason(error)}`);
      throw new Error(reason);
    }

    const writeData = async (data: any, key: string): Promise<any> => {
      const json = JSON.stringify(data, BufferJSON.replacer);
      const [response, error] = await this.providerFiles.write(instance, key, {
        data: json,
      });
      if (error) {
        throw error;
      }
      return response;
    };

    const readData = async (key: string): Promise<any> => {
      const [response, error] = await this.providerFiles.read(
        instance,
        key,
        key === 'creds' ? BOOT_ANSWER_MS : undefined,
      );
      if (error) {
        // The file server answers 400 when there is no such file. With any other error, or no answer, nobody said the
        // session is empty: the next save would replace the stored one.
        if (key === 'creds' && ![400, 404].includes(response?.status))
          throw new Error(`Session not read from the file server: ${shortErrorReason(error)}`);
        // this.logger.error(['readData', error?.message, error?.stack]);
        return;
      }
      if (isNotEmpty(response?.data)) {
        return JSON.parse(JSON.stringify(response.data), BufferJSON.reviver);
      }
    };

    const removeData = async (key: string) => {
      const [response, error] = await this.providerFiles.delete(instance, key);
      if (error) {
        // this.logger.error(['removeData', error?.message, error?.stack]);
        return;
      }

      return response;
    };

    const removeCreds = async () => {
      const [response, error] = await this.providerFiles.removeSession(instance);
      if (error) {
        // this.logger.error(['removeData', error?.message, error?.stack]);
        return;
      }

      logger.info({ action: 'remove.session', instance, response });

      return;
    };

    const creds: AuthenticationCreds = (await readData('creds')) || initAuthCreds();

    return {
      state: {
        creds,
        keys: {
          get: async (type, ids: string[]) => {
            // eslint-disable-next-line @typescript-eslint/ban-ts-comment
            // @ts-ignore
            const data: { [_: string]: SignalDataTypeMap[type] } = {};
            await Promise.all(
              ids.map(async (id) => {
                let value = await readData(`${type}-${id}`);
                if (type === 'app-state-sync-key' && value) {
                  value = proto.Message.AppStateSyncKeyData.create(value);
                }

                data[id] = value;
              }),
            );

            return data;
          },
          set: async (data: any) => {
            const store = async () => {
              const { stores, deletes } = storedFirst(data);
              for (const [key, value] of stores) await writeData(value, key);
              for (const key of deletes) await removeData(key);
            };

            await keysStored(instance, store());
          },
        },
      },
      saveCreds: async () => {
        return await writeData(creds, 'creds');
      },

      removeCreds,
    };
  }
}

const logger = new Logger('useMultiFileAuthStatePrisma');
