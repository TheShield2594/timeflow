/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional https base URL of the Jira site; tickets link to `<base>/browse/KEY`. */
  readonly VITE_JIRA_BASE_URL?: string;
}
