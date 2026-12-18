import { openDatabase, type DatabaseContext } from './storage/database.ts';
import { IdentityService } from './domains/identity/identity-service.ts';
import { OperationsLogger } from './domains/operations/logger.ts';
import { ContactService } from './domains/contacts/contact-service.ts';
import { MediaStorageService } from './domains/messages/media-storage.ts';
import { MessageStateMachine } from './domains/messages/state-machine.ts';
import { MessageService } from './domains/messages/message-service.ts';
import { OperationsService } from './domains/operations/operations-service.ts';
import { InstanceAuthStore } from './domains/instances/auth-store.ts';
import { BaileysMotor, type BaileysSocketFactory } from './domains/instances/baileys-motor.ts';
import { InstanceService } from './domains/instances/instance-service.ts';
import { RealtimeWsHub } from './realtime/ws-hub.ts';

export interface AppContext {
  dbContext: DatabaseContext;
  identity: IdentityService;
  logger: OperationsLogger;
  contacts: ContactService;
  mediaStorage: MediaStorageService;
  stateMachine: MessageStateMachine;
  messages: MessageService;
  operations: OperationsService;
  authStore: InstanceAuthStore;
  motor: BaileysMotor;
  instances: InstanceService;
  wsHub: RealtimeWsHub;
  shutdown: () => Promise<void>;
}

export function createAppContext(options?: {
  rootDir?: string;
  socketFactory?: BaileysSocketFactory;
}): AppContext {
  const dbContext = openDatabase({ rootDir: options?.rootDir });
  const { db, layout } = dbContext;

  const identity = new IdentityService(db);
  const logger = new OperationsLogger(db);
  const contacts = new ContactService(db);
  const mediaStorage = new MediaStorageService(db, layout);
  const stateMachine = new MessageStateMachine(db);
  const messages = new MessageService({
    db,
    contacts,
    mediaStorage,
    stateMachine,
    logger,
  });
  const operations = new OperationsService(db, layout, stateMachine);
  const authStore = new InstanceAuthStore(layout);
  const motor = new BaileysMotor({
    db,
    authStore,
    contacts,
    messages,
    logger,
    socketFactory: options?.socketFactory,
  });
  const instances = new InstanceService({
    db,
    authStore,
    motor,
    identity,
    logger,
  });
  const wsHub = new RealtimeWsHub(identity);

  motor.setInstanceUpdatedCallback((instanceId) => {
    const updated = instances.getInstanceById(instanceId);
    if (updated) {
      wsHub.broadcastForInstance(instanceId, {
        type: 'instance.updated',
        instance: updated,
      });
    }
  });

  messages.setEventSink({
    onConversationUpdated: (conversation) => {
      wsHub.broadcastForInstance(conversation.instanceId, {
        type: 'conversation.updated',
        conversation,
      });
    },
    onMessageCreated: (message) => {
      wsHub.broadcastForInstance(message.instanceId, {
        type: 'message.created',
        message,
      });
    },
    onMessageUpdated: (message) => {
      wsHub.broadcastForInstance(message.instanceId, {
        type: 'message.updated',
        message,
      });
    },
    onMessageTransition: (transition) => {
      wsHub.broadcastForInstance(transition.instanceId, {
        type: 'message.transition',
        transition,
      });
    },
    onContactUpdated: (contact) => {
      wsHub.broadcastForInstance(contact.instanceId, {
        type: 'contact.updated',
        contact,
      });
    },
  });

  const unsubscribeLogs = logger.subscribe((log) => {
    if (log.level !== 'debug') {
      wsHub.broadcastLog(log.instanceId, { type: 'log.created', log });
    }
  });

  const shutdown = async () => {
    unsubscribeLogs();
    await motor.shutdownAll();
    wsHub.close();
    dbContext.close();
  };

  return {
    dbContext,
    identity,
    logger,
    contacts,
    mediaStorage,
    stateMachine,
    messages,
    operations,
    authStore,
    motor,
    instances,
    wsHub,
    shutdown,
  };
}
