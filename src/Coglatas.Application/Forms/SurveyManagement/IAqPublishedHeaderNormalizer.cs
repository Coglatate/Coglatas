using Coglatas.Application.Files;
using Coglatas.Domain.Entities;

namespace Coglatas.Application.Forms.SurveyManagement;

public interface IAqPublishedHeaderNormalizer
{
    byte[]? Normalize(FileImageCandidate source, FormDesignCrop? crop);
}
