FROM mcr.microsoft.com/dotnet/sdk:11.0.100@sha256:65f3c7c6a25a239ab3e6719f2896147e7b68242ff2d8818dd70498bde6ef8bea

WORKDIR /workspace

ARG DEV_UID=1000
ARG DEV_GID=1000

ENV HOME=/home/coglatas-dev \
    DOTNET_CLI_HOME=/home/coglatas-dev \
    ASPNETCORE_ENVIRONMENT=Development \
    ASPNETCORE_URLS=http://0.0.0.0:8080 \
    DOTNET_USE_POLLING_FILE_WATCHER=true \
    DOTNET_WATCH_SUPPRESS_LAUNCH_BROWSER=true \
    NUGET_PACKAGES=/home/coglatas-dev/.nuget/packages \
    BACKEND_USE_WATCH=false

EXPOSE 8080

RUN test "$DEV_UID" -gt 0 && test "$DEV_GID" -gt 0 \
    && install -d -m 0750 -o "$DEV_UID" -g "$DEV_GID" \
         /home/coglatas-dev /home/coglatas-dev/.nuget /home/coglatas-dev/.nuget/packages \
         /workspace/src/Coglatas.Web/data \
    && for directory in /home/coglatas-dev/.nuget/packages /workspace/src/Coglatas.Web/data; do \
         install -m 0600 -o "$DEV_UID" -g "$DEV_GID" /dev/null "$directory/.coglatas-volume-owner" || exit 1; \
       done
USER ${DEV_UID}:${DEV_GID}

CMD ["bash", "-c", "for directory in /workspace /home/coglatas-dev/.nuget/packages /workspace/src/Coglatas.Web/data; do test -w \"$directory\" || { echo \"Development path is not writable by the configured non-root identity: $directory\" >&2; exit 1; }; done && mkdir -p src/Coglatas.Web/wwwroot && dotnet tool restore && dotnet restore src/Coglatas.Web/Coglatas.Web.csproj /p:RestoreFallbackFolders= && dotnet ef database update --project src/Coglatas.Infrastructure --startup-project src/Coglatas.Web && if [ \"${BACKEND_USE_WATCH}\" = \"true\" ]; then dotnet watch --project src/Coglatas.Web/Coglatas.Web.csproj run --no-launch-profile; else dotnet run --project src/Coglatas.Web/Coglatas.Web.csproj --no-launch-profile; fi"]
