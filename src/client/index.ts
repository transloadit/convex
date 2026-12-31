import type { AssemblyStatus } from '@transloadit/zod/v3/assemblyStatus'
import type { AssemblyInstructionsInput } from '@transloadit/zod/v3/template'
import { actionGeneric, mutationGeneric, type PaginationOptions, queryGeneric } from 'convex/server'
import { type ObjectType, v } from 'convex/values'
import type { ComponentApi } from '../component/_generated/component.ts'
import {
  type AssemblyOptions,
  type AssemblyResponse,
  type AssemblyResultResponse,
  type CreateAssemblyArgs,
  type StorageConfig,
  type StoredAssetReference,
  type StoredAssetResponse,
  type StoredMediaResponse,
  vAlbumResultResponse,
  vAssemblyIdArgs,
  vAssemblyOptions,
  vAssemblyResponse,
  vAssemblyResultResponse,
  vCreateAssemblyArgs,
  vCreateAssemblyReturn,
  type vGetStoredMediaArgs,
  vListAlbumResultsArgs,
  vListAssembliesArgs,
  vListResultsArgs,
  type vListStoredMediaArgs,
  vPurgeAlbumArgs,
  vPurgeAlbumResponse,
  vQueueWebhookResponse,
  vStoreAssemblyMetadataArgs,
  vWebhookActionArgs,
  vWebhookResponse,
} from '../shared/schemas.ts'
import type { StoredAsset } from '../shared/storedAssets.ts'
import type { RunActionCtx, RunMutationCtx, RunQueryCtx } from './types.ts'

export {
  assemblyStatusErrCodeSchema,
  assemblyStatusOkCodeSchema,
  assemblyStatusResultsSchema,
  assemblyStatusSchema,
  isAssemblyBusy,
  isAssemblyBusyStatus,
  isAssemblyErrorStatus,
  isAssemblyOkStatus,
  isAssemblySysError,
  isAssemblyTerminal,
  isAssemblyTerminalError,
  isAssemblyTerminalOk,
  isAssemblyTerminalOkStatus,
} from '@transloadit/zod/v3/assemblyStatus'
export {
  buildWebhookQueueArgs,
  handleWebhookRequest,
  parseAndVerifyTransloaditWebhook,
  parseTransloaditWebhook,
} from '../component/apiUtils.ts'
export type {
  NormalizedAssemblyUrls,
  TransloaditAssembly,
} from '../shared/assemblyUrls.ts'
export {
  ASSEMBLY_STATUS_COMPLETED,
  ASSEMBLY_STATUS_UPLOADING,
  getAssemblyStage,
  isAssemblyCompletedStatus,
  isAssemblyUploadingStatus,
  normalizeAssemblyUploadUrls,
  parseAssemblyFields,
  parseAssemblyResults,
  parseAssemblyStatus,
  parseAssemblyUrls,
} from '../shared/assemblyUrls.ts'
export { pollAssembly } from '../shared/pollAssembly.ts'
export type {
  ImageResizeResult,
  ResultByRobot,
  ResultForRobot,
  StoreResult,
  TransloaditResult,
  VideoEncodeResult,
  VideoThumbsResult,
} from '../shared/resultTypes.ts'
export {
  getResultOriginalKey,
  getResultUrl,
} from '../shared/resultUtils.ts'
export type {
  AlbumResultResponse,
  ParsedWebhookRequest,
  StorageConfig,
  StoredAssetDeletion,
  StoredAssetReference,
  StoredAssetResponse,
  StoredMediaResponse,
  VerifiedWebhookRequest,
  WebhookActionArgs,
} from '../shared/schemas.ts'
export {
  vStoredAsset,
  vStoredAssetResponse,
  vStoredAssetResponsePage,
  vStoredMediaResponse,
  vStoredMediaResponsePage,
} from '../shared/schemas.ts'
export type { StoredAssemblyAsset, StoredAsset } from '../shared/storedAssets.ts'
export { selectStoredAssets } from '../shared/storedAssets.ts'
export type { AssemblyInstructionsInput, AssemblyStatus }
export { vAlbumResultResponse, vAssemblyResponse, vAssemblyResultResponse, vCreateAssemblyArgs }

export interface TransloaditConfig {
  authKey: string
  authSecret: string
  /**
   * Transloadit Storage Workspace whose receipts completed Assemblies register. Receipts from any
   * other Workspace fail verification. Defaults to TRANSLOADIT_WORKSPACE; unset disables ingestion.
   */
  storageWorkspace?: string
}

export interface RefreshAssemblyOptions {
  /** One or more server-chosen fields that must match the fetched Assembly before saving it. */
  expectedFields: Record<string, string>
}

export type TransloaditComponent = ComponentApi

function optionalEnv(name: string): string | undefined {
  return process.env[name] || undefined
}

function requireEnv(names: string[]): string {
  for (const name of names) {
    const value = process.env[name]
    if (value) {
      return value
    }
  }
  throw new Error(`Missing ${names.join(' or ')} environment variable`)
}

export type { AssemblyOptions, AssemblyResponse, AssemblyResultResponse, CreateAssemblyArgs }
export { vAssemblyOptions }

/**
 * Reads and writes the given config, but leaves the Auth Secret out of JSON and of console.log. Node.js
 * does not print the values of getters; Convex does, unless there is an `inspect` function. The
 * helpers are not enumerable, so that copies of the config stay plain and complete.
 */
function hideSecret(config: TransloaditConfig): TransloaditConfig {
  const toJSON = () => ({ authKey: config.authKey, storageWorkspace: config.storageWorkspace })
  const wrapper: TransloaditConfig = {
    get authKey() {
      return config.authKey
    },
    set authKey(value) {
      config.authKey = value
    },
    get authSecret() {
      return config.authSecret
    },
    set authSecret(value) {
      config.authSecret = value
    },
    get storageWorkspace() {
      return config.storageWorkspace
    },
    set storageWorkspace(value) {
      config.storageWorkspace = value
    },
  }
  return Object.defineProperties(wrapper, {
    toJSON: { value: toJSON },
    inspect: { value: () => JSON.stringify(toJSON()) },
  })
}

/**
 * @deprecated Prefer `Transloadit` for new code.
 */
export class TransloaditClient {
  declare component: TransloaditComponent
  declare config: TransloaditConfig

  constructor(component: TransloaditComponent, config?: Partial<TransloaditConfig>) {
    this.component = component
    let { authKey, authSecret } = config ?? {}
    // Keep the writable config API, but do not require signing credentials for local receipt reads
    // or Convex's module analysis. Each operation reads only the credentials it needs.
    this.config = {
      get authKey() {
        return authKey ?? requireEnv(['TRANSLOADIT_KEY'])
      },
      set authKey(value: string) {
        authKey = value
      },
      get authSecret() {
        return authSecret ?? requireEnv(['TRANSLOADIT_SECRET'])
      },
      set authSecret(value: string) {
        authSecret = value
      },
      storageWorkspace: config?.storageWorkspace ?? optionalEnv('TRANSLOADIT_WORKSPACE'),
    }
    let current = hideSecret(this.config)
    Object.defineProperty(this, 'config', {
      enumerable: true,
      get: () => current,
      set: (value: TransloaditConfig) => {
        current = hideSecret(value)
      },
    })
  }

  private get storage(): StorageConfig | undefined {
    return this.config.storageWorkspace ? { workspace: this.config.storageWorkspace } : undefined
  }

  static create(component: TransloaditComponent, config: TransloaditConfig) {
    return new TransloaditClient(component, config)
  }

  async createAssembly(ctx: RunActionCtx, args: CreateAssemblyArgs) {
    return ctx.runAction(this.component.lib.createAssembly, {
      ...args,
      config: { authKey: this.config.authKey, authSecret: this.config.authSecret },
    })
  }

  async createAssemblyOptions(ctx: RunActionCtx, args: CreateAssemblyArgs) {
    return ctx.runAction(this.component.lib.createAssemblyOptions, {
      ...args,
      config: { authKey: this.config.authKey, authSecret: this.config.authSecret },
    })
  }

  async handleWebhook(
    ctx: RunActionCtx,
    args: {
      payload: unknown
      rawBody?: string
      signature?: string
      /** Trusted server-side opt-out only; never accept this flag from HTTP or client input. */
      verifySignature?: boolean
    },
  ) {
    return ctx.runAction(this.component.lib.handleWebhook, {
      ...args,
      config: { authSecret: this.config.authSecret },
      storage: this.storage,
    })
  }

  async queueWebhook(
    ctx: RunActionCtx,
    args: {
      payload: unknown
      rawBody?: string
      signature?: string
      /** Trusted server-side opt-out only; never accept this flag from HTTP or client input. */
      verifySignature?: boolean
    },
  ) {
    return ctx.runAction(this.component.lib.queueWebhook, {
      ...args,
      config: { authSecret: this.config.authSecret },
      storage: this.storage,
    })
  }

  async refreshAssembly(ctx: RunActionCtx, assemblyId: string, options?: RefreshAssemblyOptions) {
    const expectedFields = options?.expectedFields
    if (options !== undefined) {
      // Convex can omit undefined values and the __proto__ key when serializing the checks.
      const entries = Object.entries(expectedFields ?? {})
      if (
        entries.length === 0 ||
        entries.some(([key, value]) => key === '__proto__' || typeof value !== 'string')
      ) {
        throw new TypeError('expectedFields must be a nonempty string map without __proto__')
      }
    }
    return ctx.runAction(this.component.lib.refreshAssembly, {
      assemblyId,
      ...(expectedFields === undefined ? {} : { expectedFields }),
      config: { authKey: this.config.authKey, authSecret: this.config.authSecret },
      storage: this.storage,
    })
  }

  async getAssemblyStatus(ctx: RunQueryCtx, assemblyId: string) {
    return ctx.runQuery(this.component.lib.getAssemblyStatus, { assemblyId })
  }

  async listAssemblies(
    ctx: RunQueryCtx,
    args?: { status?: string; userId?: string; limit?: number },
  ) {
    return ctx.runQuery(this.component.lib.listAssemblies, args ?? {})
  }

  async listResults(
    ctx: RunQueryCtx,
    args: { assemblyId: string; stepName?: string; limit?: number },
  ) {
    return ctx.runQuery(this.component.lib.listResults, args)
  }

  /**
   * Newest album results, at most 500. `createdAfter` skips older rows in the index, `stepNames`
   * keeps only those Steps' results among them, and `assemblyFields` joins those keys of each
   * remaining result's Assembly `fields` in the same call.
   */
  async listAlbumResults(
    ctx: RunQueryCtx,
    args: {
      album: string
      limit?: number
      createdAfter?: number
      stepNames?: string[]
      assemblyFields?: string[]
    },
  ) {
    return ctx.runQuery(this.component.lib.listAlbumResults, args)
  }

  /**
   * Visible Storage receipts of one album from local indexed data. Call it only from an app query
   * that has authorized the viewer; receipts are private metadata, not delivery credentials.
   */
  async listStoredAssets(
    ctx: RunQueryCtx,
    args: { album: string; paginationOpts: PaginationOptions },
  ) {
    return ctx.runQuery(this.component.lib.listStoredAssets, args)
  }

  /** Grouped receipts for an app-authorized viewer; producer mappings must be server-chosen. */
  async listStoredMedia(ctx: RunQueryCtx, args: ObjectType<typeof vListStoredMediaArgs>) {
    return ctx.runQuery(this.component.lib.listStoredMedia, args)
  }

  /** One exact grouped original; app access checks still apply to every returned receipt. */
  async getStoredMedia(
    ctx: RunQueryCtx,
    args: Omit<ObjectType<typeof vGetStoredMediaArgs>, 'workspace'> & { workspace?: string },
  ): Promise<StoredMediaResponse | null> {
    const workspace = args.workspace ?? this.config.storageWorkspace
    if (!workspace) return null
    return ctx.runQuery(this.component.lib.getStoredMedia, {
      workspace,
      assetId: args.assetId,
      versionId: args.versionId,
      album: args.album,
      originalSteps: args.originalSteps,
      renditions: args.renditions,
    })
  }

  /** One exact visible version, or null when it is unknown or awaiting deletion. */
  async getStoredAsset(
    ctx: RunQueryCtx,
    args: { assetId: string; versionId: string; workspace?: string },
  ): Promise<StoredAssetResponse | null> {
    const workspace = args.workspace ?? this.config.storageWorkspace
    if (!workspace) return null
    return ctx.runQuery(this.component.lib.getStoredAsset, {
      workspace,
      assetId: args.assetId,
      versionId: args.versionId,
    })
  }

  async listStoredAssetsForAssembly(
    ctx: RunQueryCtx,
    args: { assemblyId: string; limit?: number },
  ) {
    return ctx.runQuery(this.component.lib.listStoredAssetsForAssembly, args)
  }

  /** Hides expired assets immediately; their rows remain until Storage confirms deletion. */
  async requestStoredAssetDeletion(
    ctx: RunMutationCtx,
    args: { album?: string; createdBefore: number; limit?: number; cursor?: string },
  ) {
    return ctx.runMutation(this.component.lib.requestStoredAssetDeletion, args)
  }

  /** Dry run of `requestStoredAssetDeletion`, with the same newest-version rule. */
  async previewStoredAssetExpiry(
    ctx: RunQueryCtx,
    args: { album?: string; createdBefore: number; limit?: number; cursor?: string },
  ) {
    return ctx.runQuery(this.component.lib.previewStoredAssetExpiry, args)
  }

  /** Records unregistered Storage objects as hidden before deleting them. */
  async adoptStoredAssetsForDeletion(
    ctx: RunMutationCtx,
    args: { album?: string; assets: StoredAsset[] },
  ) {
    return ctx.runMutation(this.component.lib.adoptStoredAssetsForDeletion, args)
  }

  async listStoredAssetDeletions(
    ctx: RunQueryCtx,
    args: { album?: string; paginationOpts: PaginationOptions },
  ) {
    return ctx.runQuery(this.component.lib.listStoredAssetDeletions, args)
  }

  async completeStoredAssetDeletion(ctx: RunMutationCtx, args: StoredAssetReference) {
    return ctx.runMutation(this.component.lib.completeStoredAssetDeletion, args)
  }

  async failStoredAssetDeletion(
    ctx: RunMutationCtx,
    args: StoredAssetReference & { error: string },
  ) {
    return ctx.runMutation(this.component.lib.failStoredAssetDeletion, args)
  }

  async storeAssemblyMetadata(
    ctx: RunMutationCtx,
    args: ObjectType<typeof vStoreAssemblyMetadataArgs>,
  ) {
    return ctx.runMutation(this.component.lib.storeAssemblyMetadata, args)
  }

  /** @deprecated Public wrappers have no app authorization; call client methods from your own functions. */
  api() {
    return makeTransloaditAPI(this.component, this.config)
  }
}

export class Transloadit extends TransloaditClient {}

/**
 * @deprecated Prefer `new Transloadit(...)`.
 */
export function createTransloadit(
  component: TransloaditComponent,
  config?: Partial<TransloaditConfig>,
) {
  return new Transloadit(component, config)
}

/**
 * @deprecated These public wrappers do not authorize callers. Use `Transloadit` from app functions
 * that check access and choose signing inputs on the server. Retained for existing integrations.
 */
export function makeTransloaditAPI(
  component: TransloaditComponent,
  config?: Partial<TransloaditConfig>,
) {
  const resolveWebhookConfig = () => ({
    authSecret: config?.authSecret ?? requireEnv(['TRANSLOADIT_SECRET']),
    storageWorkspace: config?.storageWorkspace ?? optionalEnv('TRANSLOADIT_WORKSPACE'),
  })
  const resolveConfig = (): TransloaditConfig => ({
    authKey: config?.authKey ?? requireEnv(['TRANSLOADIT_KEY']),
    ...resolveWebhookConfig(),
  })
  const resolveStorage = (
    resolved: Pick<TransloaditConfig, 'storageWorkspace'>,
  ): StorageConfig | undefined =>
    resolved.storageWorkspace ? { workspace: resolved.storageWorkspace } : undefined
  // Stored asset reads are intentionally absent: expose receipts only through app-authorized queries.
  // Likewise, callers cannot pick Assembly `fields` to join onto album results: an app query that
  // authorizes the caller can, as the example gallery does.
  const { assemblyFields: _assemblyFields, ...albumResultsArgs } = vListAlbumResultsArgs

  return {
    createAssembly: actionGeneric({
      args: vCreateAssemblyArgs,
      returns: vCreateAssemblyReturn,
      handler: async (ctx, args) => {
        const resolvedConfig = resolveConfig()
        return ctx.runAction(component.lib.createAssembly, {
          ...args,
          config: { authKey: resolvedConfig.authKey, authSecret: resolvedConfig.authSecret },
        })
      },
    }),
    createAssemblyOptions: actionGeneric({
      args: vCreateAssemblyArgs,
      returns: vAssemblyOptions,
      handler: async (ctx, args) => {
        const resolvedConfig = resolveConfig()
        return ctx.runAction(component.lib.createAssemblyOptions, {
          ...args,
          config: { authKey: resolvedConfig.authKey, authSecret: resolvedConfig.authSecret },
        })
      },
    }),
    handleWebhook: actionGeneric({
      args: vWebhookActionArgs,
      returns: vWebhookResponse,
      handler: async (ctx, args) => {
        const resolvedConfig = resolveWebhookConfig()
        return ctx.runAction(component.lib.handleWebhook, {
          ...args,
          config: { authSecret: resolvedConfig.authSecret },
          storage: resolveStorage(resolvedConfig),
        })
      },
    }),
    queueWebhook: actionGeneric({
      args: vWebhookActionArgs,
      returns: vQueueWebhookResponse,
      handler: async (ctx, args) => {
        const resolvedConfig = resolveWebhookConfig()
        return ctx.runAction(component.lib.queueWebhook, {
          ...args,
          config: { authSecret: resolvedConfig.authSecret },
          storage: resolveStorage(resolvedConfig),
        })
      },
    }),
    refreshAssembly: actionGeneric({
      args: vAssemblyIdArgs,
      returns: vWebhookResponse,
      handler: async (ctx, args) => {
        const resolvedConfig = resolveConfig()
        return ctx.runAction(component.lib.refreshAssembly, {
          ...args,
          config: { authKey: resolvedConfig.authKey, authSecret: resolvedConfig.authSecret },
          storage: resolveStorage(resolvedConfig),
        })
      },
    }),
    getAssemblyStatus: queryGeneric({
      args: vAssemblyIdArgs,
      returns: v.union(vAssemblyResponse, v.null()),
      handler: async (ctx, args) => {
        return ctx.runQuery(component.lib.getAssemblyStatus, args)
      },
    }),
    listAssemblies: queryGeneric({
      args: vListAssembliesArgs,
      returns: v.array(vAssemblyResponse),
      handler: async (ctx, args) => {
        return ctx.runQuery(component.lib.listAssemblies, args)
      },
    }),
    listResults: queryGeneric({
      args: vListResultsArgs,
      returns: v.array(vAssemblyResultResponse),
      handler: async (ctx, args) => {
        return ctx.runQuery(component.lib.listResults, args)
      },
    }),
    listAlbumResults: queryGeneric({
      args: albumResultsArgs,
      returns: v.array(vAssemblyResultResponse),
      handler: async (ctx, args) => {
        return ctx.runQuery(component.lib.listAlbumResults, args)
      },
    }),
    purgeAlbum: mutationGeneric({
      args: vPurgeAlbumArgs,
      returns: vPurgeAlbumResponse,
      handler: async (ctx, args) => {
        return ctx.runMutation(component.lib.purgeAlbum, args)
      },
    }),
    storeAssemblyMetadata: mutationGeneric({
      args: vStoreAssemblyMetadataArgs,
      returns: v.union(vAssemblyResponse, v.null()),
      handler: async (ctx, args) => {
        return ctx.runMutation(component.lib.storeAssemblyMetadata, args)
      },
    }),
  }
}
