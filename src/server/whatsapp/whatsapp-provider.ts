import { EventEmitter } from 'events';
import { AuthStorage } from './auth-storage';
import { ConnectionManager } from './connection-manager';
import { DeliveryTracker } from './delivery-tracker';
import { EventProcessor } from './event-processor';
import { MediaService } from './media-service';
import { MessageService } from './message-service';
import { WhatsAppObservability } from './observability';
import { RecipientResolver } from './recipient-resolver';
import { ReconnectionManager } from './reconnection-manager';
import { SessionManager } from './session-manager';
import type {
  BaileysSocketFactory,
  ConnectionAttemptResult,
  InstanceStateSnapshot,
  IWhatsAppProvider,
  OutboundMessageRecordStore,
  PairingCodeResult,
  ProviderMessagePersistence,
  ReconnectionPolicyConfig,
  WhatsAppDiagnosticsSummary,
  WhatsAppOutboundMessageInput,
  WhatsAppProviderEventMap,
  WhatsAppSendResult
} from './types';

export interface WhatsAppProviderOptions {
  authDir?: string;
  outboundStore: OutboundMessageRecordStore;
  providerMessageStore: ProviderMessagePersistence;
  connectionOptions?: {
    socketFactory?: BaileysSocketFactory;
    knownInstanceIdsProvider?: () => string[];
    qrTtlMs?: number;
    pairingReadinessTimeoutMs?: number;
  };
  reconnectionPolicy?: ReconnectionPolicyConfig;
}

export class WhatsAppProvider extends EventEmitter implements IWhatsAppProvider {
  private readonly authStorage: AuthStorage;
  private readonly sessionManager: SessionManager;
  private readonly reconnectionManager: ReconnectionManager;
  private readonly resolver: RecipientResolver;
  private readonly mediaService: MediaService;
  private readonly deliveryTracker: DeliveryTracker;
  private readonly observability: WhatsAppObservability;
  private readonly eventProcessor: EventProcessor;
  private readonly connectionManager: ConnectionManager;
  private readonly messageService: MessageService;

  constructor(options: WhatsAppProviderOptions) {
    super();

    this.observability = new WhatsAppObservability((entry) => {
      this.emit('log', entry);
    });
    this.authStorage = new AuthStorage(options.authDir);
    this.sessionManager = new SessionManager();
    this.reconnectionManager = new ReconnectionManager(options.reconnectionPolicy);
    this.resolver = new RecipientResolver();
    this.mediaService = new MediaService();
    this.deliveryTracker = new DeliveryTracker(
      options.outboundStore,
      this.resolver,
      (receipt) => this.emit('message.status', receipt)
    );
    this.eventProcessor = new EventProcessor(
      this.sessionManager,
      this.resolver,
      this.mediaService,
      this.deliveryTracker,
      options.providerMessageStore,
      this.observability
    );
    this.connectionManager = new ConnectionManager({
      authStorage: this.authStorage,
      sessionManager: this.sessionManager,
      reconnectionManager: this.reconnectionManager,
      eventProcessor: this.eventProcessor,
      providerMessageStore: options.providerMessageStore,
      observability: this.observability,
      socketFactory: options.connectionOptions?.socketFactory,
      knownInstanceIdsProvider: options.connectionOptions?.knownInstanceIdsProvider,
      qrTtlMs: options.connectionOptions?.qrTtlMs,
      pairingReadinessTimeoutMs: options.connectionOptions?.pairingReadinessTimeoutMs,
      onStateChange: (snapshot) => this.emit('instance.state', snapshot),
      onInboundMessage: (inbound) => this.emit('message.inbound', inbound),
      onLidMapped: (mapping) => this.emit('lid.mapped', mapping)
    });
    this.messageService = new MessageService(
      this.connectionManager,
      this.resolver,
      this.mediaService,
      this.deliveryTracker,
      options.outboundStore,
      options.providerMessageStore,
      this.observability
    );
  }

  override on<K extends keyof WhatsAppProviderEventMap>(
    event: K,
    listener: (payload: WhatsAppProviderEventMap[K]) => void
  ): this {
    return super.on(event, listener);
  }

  override off<K extends keyof WhatsAppProviderEventMap>(
    event: K,
    listener: (payload: WhatsAppProviderEventMap[K]) => void
  ): this {
    return super.off(event, listener);
  }

  start(): Promise<void> {
    return this.connectionManager.start();
  }

  stop(): Promise<void> {
    return this.connectionManager.stop();
  }

  connect(instanceId: string): Promise<ConnectionAttemptResult> {
    return this.connectionManager.connect(instanceId);
  }

  requestPairingCode(instanceId: string, phoneNumber: string): Promise<PairingCodeResult> {
    return this.connectionManager.requestPairingCode(instanceId, phoneNumber);
  }

  disconnect(instanceId: string): Promise<void> {
    return this.connectionManager.disconnect(instanceId);
  }

  restart(instanceId: string): Promise<ConnectionAttemptResult> {
    return this.connectionManager.restart(instanceId);
  }

  async removeInstance(instanceId: string): Promise<void> {
    await this.connectionManager.removeInstance(instanceId);
    this.resolver.clearInstance(instanceId);
  }

  sendMessage(input: WhatsAppOutboundMessageInput): Promise<WhatsAppSendResult> {
    return this.messageService.sendMessage(input);
  }

  getInstanceState(instanceId: string): InstanceStateSnapshot {
    return this.connectionManager.getInstanceState(instanceId);
  }

  getAllInstanceStates(): InstanceStateSnapshot[] {
    return this.connectionManager.getAllInstanceStates();
  }

  getActiveSessionCount(): number {
    return this.connectionManager.getDiagnostics().activeSockets;
  }

  getDiagnostics(): WhatsAppDiagnosticsSummary {
    return this.connectionManager.getDiagnostics();
  }

  isConnected(instanceId: string): boolean {
    return this.connectionManager.isConnected(instanceId);
  }
}
