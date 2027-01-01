/** Address of the picture of an Azure DevOps user, as Pull Requests and work items describe them */
export function azurePictureUrl(identity: any): string | undefined {
  return identity?._links?.avatar?.href || identity?.imageUrl || undefined;
}
