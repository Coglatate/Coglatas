using Coglatas.Application.Common.Tenancy;
using Coglatas.Domain.Enums;

namespace Coglatas.Web.Configuration;

internal static class SharedRegistrationTenantRouting
{
    internal static bool UsesSessionSelection(TenancyOptions options) =>
        options.AppMode != AppMode.OnPremSingleTenant &&
        options.TenantResolutionStrategy == TenantResolutionStrategy.Session;
}
