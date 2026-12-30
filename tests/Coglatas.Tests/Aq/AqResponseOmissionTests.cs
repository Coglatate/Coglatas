using System.Text.Json;
using Coglatas.Application.Forms.SurveyManagement;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
public sealed class AqResponseOmissionTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("opaque+/=")]
    public void CataloguePreservesOpaqueCursorsAndOmitsTheTerminalCursor(string? cursor)
    {
        var page = new AqWorkspaceResponseCatalogue([], 0, 0, cursor);
        var json = JsonSerializer.SerializeToElement(page, JsonSerializerOptions.Web);

        Assert.Equal(cursor is not null, json.TryGetProperty("nextCursor", out var wireCursor));
        if (cursor is not null)
            Assert.Equal(cursor, wireCursor.GetString());
        Assert.Equal(cursor, json.Deserialize<AqWorkspaceResponseCatalogue>(JsonSerializerOptions.Web)!.NextCursor);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("f1cc97d9-983a-436a-bfb2-e7815c28ece2")]
    public void PublicationPreservesTheHeaderIdAndOmitsItAfterRevocation(string? id)
    {
        Guid? headerId = id is null ? null : Guid.Parse(id);
        var publication = new AqEventHeaderPublication(8, headerId);
        var json = JsonSerializer.SerializeToElement(publication, JsonSerializerOptions.Web);

        Assert.Equal(8, json.GetProperty("targetVersionNo").GetInt64());
        Assert.Equal(headerId.HasValue, json.TryGetProperty("headerImageRef", out var wireHeader));
        if (headerId.HasValue)
            Assert.Equal(headerId.Value, wireHeader.GetGuid());
        Assert.Equal(publication, json.Deserialize<AqEventHeaderPublication>(JsonSerializerOptions.Web));
    }
}
