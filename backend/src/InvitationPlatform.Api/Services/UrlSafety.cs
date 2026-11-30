using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace InvitationPlatform.Api.Services;

/// <summary>
/// Keeps script-bearing URLs out of invitation content. Templates put map, memories, contact and
/// programme links straight into <c>href</c> attributes; HTML-escaping stops markup injection but
/// not a <c>javascript:</c> URL, which runs on click. Every string in the content passes through
/// here on save and again on read, so data stored before this existed is covered too.
/// </summary>
public static partial class UrlSafety
{
    /// <summary>
    /// True for a value a browser would treat as an executable URL. Browsers drop ASCII tabs and
    /// newlines inside a URL and ignore leading whitespace/control characters, so
    /// "java&#9;script:" is still javascript: — the check does the same first.
    /// </summary>
    public static bool IsDangerous(string? value)
    {
        if (string.IsNullOrEmpty(value)) return false;
        // Exactly what a browser does before reading the scheme: trim leading/trailing control
        // characters and spaces, and remove tabs and newlines anywhere.
        var compact = TabsAndNewlines().Replace(value.Trim(Edges), "").ToLowerInvariant();
        if (compact.StartsWith("javascript:") || compact.StartsWith("vbscript:")) return true;
        // data: URLs are fine for pictures; anything else (data:text/html…) can carry a page.
        return compact.StartsWith("data:") && !compact.StartsWith("data:image/") || compact.StartsWith("data:image/svg");
    }

    /// <summary>The value, or null when it is a script-bearing URL.</summary>
    public static string? SafeOrNull(string? value) => IsDangerous(value) ? null : value;

    /// <summary>Blanks every dangerous string anywhere in a JSON tree, in place. Returns how many.</summary>
    public static int Scrub(JsonNode? node)
    {
        var count = 0;
        switch (node)
        {
            case JsonObject obj:
                foreach (var key in obj.Select(p => p.Key).ToList())
                {
                    if (obj[key] is JsonValue v && v.TryGetValue<string>(out var s))
                    {
                        if (IsDangerous(s)) { obj[key] = ""; count++; }
                    }
                    else count += Scrub(obj[key]);
                }
                break;
            case JsonArray arr:
                for (var i = 0; i < arr.Count; i++)
                {
                    if (arr[i] is JsonValue v && v.TryGetValue<string>(out var s))
                    {
                        if (IsDangerous(s)) { arr[i] = ""; count++; }
                    }
                    else count += Scrub(arr[i]);
                }
                break;
        }
        return count;
    }

    private static readonly char[] Edges = Enumerable.Range(0, 0x21).Select(i => (char)i).ToArray();

    [GeneratedRegex("[\t\n\r]")]
    private static partial Regex TabsAndNewlines();
}
