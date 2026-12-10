export const isRepositoryOverridden = (ghRepository: string | undefined): boolean =>
  ghRepository !== undefined && ghRepository !== '';
