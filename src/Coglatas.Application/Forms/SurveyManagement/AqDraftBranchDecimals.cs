using System.Buffers;
using System.Globalization;
using System.Text;
using System.Text.Json;

namespace Coglatas.Application.Forms.SurveyManagement;

/// <summary>Transports exact decimal comparisons through browser JSON without changing stored branch rules.</summary>
internal static class AqDraftBranchDecimals
{
    private const string DecimalFormat = "0.############################";
    private const int MaximumDecimalLength = 31;
    private const int MaximumTransportBytes = 128 * 1024;

    public static JsonElement ToWire(JsonElement rules) => Rewrite(rules, toWire: true);

    public static JsonElement ToDomain(JsonElement rules) => Rewrite(rules, toWire: false);

    private static JsonElement Rewrite(JsonElement value, bool toWire)
    {
        if (!toWire && Encoding.UTF8.GetByteCount(value.GetRawText()) > MaximumTransportBytes)
            throw new ArgumentException("The branch input exceeds its size limit.");

        var buffer = new ArrayBufferWriter<byte>();
        using (var writer = new Utf8JsonWriter(buffer))
            Write(writer, value, toWire);
        using var document = JsonDocument.Parse(buffer.WrittenMemory);
        return document.RootElement.Clone();
    }

    private static void Write(Utf8JsonWriter writer, JsonElement value, bool toWire)
    {
        if (value.ValueKind == JsonValueKind.Array)
        {
            writer.WriteStartArray();
            foreach (var element in value.EnumerateArray())
                Write(writer, element, toWire);
            writer.WriteEndArray();
            return;
        }
        if (value.ValueKind != JsonValueKind.Object)
        {
            value.WriteTo(writer);
            return;
        }

        writer.WriteStartObject();
        foreach (var property in value.EnumerateObject())
        {
            writer.WritePropertyName(property.Name);
            if (property.NameEquals("operand"))
                WriteOperand(writer, property.Value, toWire);
            else
                Write(writer, property.Value, toWire);
        }
        writer.WriteEndObject();
    }

    private static void WriteOperand(Utf8JsonWriter writer, JsonElement operand, bool toWire)
    {
        if (toWire && operand.ValueKind == JsonValueKind.Number && operand.TryGetDecimal(out var stored))
        {
            writer.WriteStartObject();
            writer.WriteString("decimal", stored.ToString(DecimalFormat, CultureInfo.InvariantCulture));
            writer.WriteEndObject();
        }
        else if (!toWire && operand.ValueKind == JsonValueKind.Object)
        {
            var properties = operand.EnumerateObject();
            if (!properties.MoveNext() || !properties.Current.NameEquals("decimal") ||
                properties.Current.Value.ValueKind != JsonValueKind.String ||
                properties.Current.Value.GetString() is not { Length: > 0 and <= MaximumDecimalLength } text ||
                properties.MoveNext() || !decimal.TryParse(text,
                    NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var value) ||
                value.ToString(DecimalFormat, CultureInfo.InvariantCulture) != text)
            {
                throw new ArgumentException("A decimal branch operand must be an exact decimal in canonical form.");
            }
            writer.WriteNumberValue(value);
        }
        else
        {
            operand.WriteTo(writer);
        }
    }
}
