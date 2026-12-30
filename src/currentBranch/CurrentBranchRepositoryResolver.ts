import * as vscode from "vscode";
import { type GitApi, type GitRepository, getGitApi } from "../git/GitExtensionApi";
import { checkoutFingerprint } from "./CurrentBranchCheckout";
import { isUriInside, toRepositoryContext, toRepositoryInfo } from "./CurrentBranchRepositoryUtils";
import type {
  CurrentBranchRepositoryContext,
  CurrentBranchRepositoryInfo
} from "./CurrentBranchTypes";

interface RepositoryRegistration {
  checkoutFingerprint: string | undefined;
  stateSubscription: vscode.Disposable;
  uiSubscription?: vscode.Disposable;
}

export class CurrentBranchRepositoryResolver implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly repositoryRegistrations = new Map<string, RepositoryRegistration>();
  private gitApi?: GitApi;
  private isDisposed = false;

  readonly onDidChange = this.emitter.event;

  constructor() {
    this.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor(() => {
        this.emitter.fire();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.emitter.fire();
      })
    );
  }

  async initialize(): Promise<void> {
    try {
      this.gitApi = await getGitApi();
    } catch {
      this.gitApi = undefined;
    }

    // dispose() may run while getGitApi() is pending; subscriptions registered
    // after that point would never be disposed.
    if (this.isDisposed || !this.gitApi) {
      return;
    }

    this.subscriptions.push(
      this.gitApi.onDidOpenRepository(() => {
        this.syncRepositoryStateSubscriptions();
        this.emitter.fire();
      }),
      this.gitApi.onDidCloseRepository(() => {
        this.syncRepositoryStateSubscriptions();
        this.emitter.fire();
      })
    );

    this.syncRepositoryStateSubscriptions();
  }

  dispose(): void {
    this.isDisposed = true;
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
    for (const registration of this.repositoryRegistrations.values()) {
      disposeRepositoryRegistration(registration);
    }
    this.repositoryRegistrations.clear();
    this.emitter.dispose();
  }

  listRepositories(): CurrentBranchRepositoryInfo[] | undefined {
    if (!this.gitApi) {
      return undefined;
    }

    return this.gitApi.repositories
      .map((repository) => toRepositoryInfo(toRepositoryContext(repository)))
      .sort((left, right) => left.repositoryLabel.localeCompare(right.repositoryLabel));
  }

  resolveRepositoryContext(
    repository: CurrentBranchRepositoryInfo
  ): CurrentBranchRepositoryContext | undefined {
    if (!this.gitApi) {
      return undefined;
    }

    const match = this.gitApi.repositories.find(
      (entry) => entry.rootUri.toString() === repository.repositoryUriString
    );
    return match ? toRepositoryContext(match) : undefined;
  }

  resolveActiveRepository(): CurrentBranchRepositoryContext | undefined {
    const repositories = this.gitApi?.repositories;
    if (!repositories || repositories.length === 0) {
      return undefined;
    }

    const activeEditor = vscode.window.activeTextEditor;
    const activeUri = activeEditor?.document.uri;
    if (activeUri) {
      let deepest: GitRepository | undefined;
      for (const repository of repositories) {
        if (
          (!deepest || repository.rootUri.fsPath.length > deepest.rootUri.fsPath.length) &&
          isUriInside(activeUri, repository.rootUri)
        ) {
          deepest = repository;
        }
      }
      if (deepest) {
        return toRepositoryContext(deepest);
      }
    }

    const selectedRepository = repositories.find((repository) => repository.ui?.selected);
    if (selectedRepository) {
      return toRepositoryContext(selectedRepository);
    }

    if (repositories.length === 1) {
      return toRepositoryContext(repositories[0]);
    }

    return undefined;
  }

  private syncRepositoryStateSubscriptions(): void {
    const gitApi = this.gitApi;
    if (!gitApi) {
      return;
    }

    const liveKeys = new Set(
      gitApi.repositories.map((repository) => repository.rootUri.toString())
    );

    for (const repository of gitApi.repositories) {
      const key = repository.rootUri.toString();
      let registration = this.repositoryRegistrations.get(key);
      if (!registration) {
        const createdRegistration: RepositoryRegistration = {
          checkoutFingerprint: checkoutFingerprint(repository),
          stateSubscription: repository.state.onDidChange(() => {
            const nextFingerprint = checkoutFingerprint(repository);
            if (nextFingerprint === createdRegistration.checkoutFingerprint) {
              return;
            }
            createdRegistration.checkoutFingerprint = nextFingerprint;
            this.emitter.fire();
          })
        };
        registration = createdRegistration;
        this.repositoryRegistrations.set(key, registration);
      }

      if (!registration.uiSubscription && repository.ui?.onDidChange) {
        registration.uiSubscription = repository.ui.onDidChange(() => {
          this.emitter.fire();
        });
      }
    }

    for (const [key, registration] of this.repositoryRegistrations.entries()) {
      if (liveKeys.has(key)) {
        continue;
      }
      disposeRepositoryRegistration(registration);
      this.repositoryRegistrations.delete(key);
    }
  }
}

function disposeRepositoryRegistration(registration: RepositoryRegistration): void {
  registration.stateSubscription.dispose();
  registration.uiSubscription?.dispose();
}
