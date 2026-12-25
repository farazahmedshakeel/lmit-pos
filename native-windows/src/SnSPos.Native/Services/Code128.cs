using System.Windows;
using System.Windows.Media;

namespace SnSPos.Native.Services;

/// <summary>Code 128 encoder (subset B for text, subset C for long digit runs) and a vector barcode image.</summary>
public static class Code128
{
    private static readonly string[] Patterns =
        "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112".Split(' ');

    public static string Widths(string text)
    {
        var s = text ?? "";
        var codes = new List<int>();
        var digits = s.Length >= 4 && s.All(char.IsDigit);
        if (digits)
        {
            codes.Add(105);
            var i = 0;
            for (; i + 1 < s.Length; i += 2) codes.Add(int.Parse(s.Substring(i, 2)));
            if (i < s.Length) { codes.Add(100); codes.Add(s[i] - 32); }
        }
        else
        {
            codes.Add(104);
            foreach (var ch in s)
            {
                var c = ch - 32;
                codes.Add(c >= 0 && c < 95 ? c : 0);
            }
        }
        var sum = codes[0];
        for (var i = 1; i < codes.Count; i++) sum += codes[i] * i;
        codes.Add(sum % 103);
        codes.Add(106);
        return string.Concat(codes.Select((c) => Patterns[c]));
    }

    /// <summary>Black/white barcode image. Module width 1 unit; scale with Stretch.</summary>
    public static DrawingImage Image(string text, int height = 40, int quiet = 10)
    {
        var widths = Widths(text);
        var group = new DrawingGroup();
        group.Children.Add(new GeometryDrawing(Brushes.White, null, new RectangleGeometry(new Rect(0, 0, widths.Length + quiet * 2, height))));
        var bars = new GeometryGroup { FillRule = FillRule.Nonzero };
        double x = quiet;
        for (var i = 0; i < widths.Length; i++)
        {
            var n = widths[i] - '0';
            if (i % 2 == 0) bars.Children.Add(new RectangleGeometry(new Rect(x, 0, n, height)));
            x += n;
        }
        group.Children.Add(new GeometryDrawing(Brushes.Black, null, bars));
        var image = new DrawingImage(group);
        image.Freeze();
        return image;
    }

    public static double AspectRatio(string text, int height = 40, int quiet = 10)
    {
        var widths = Widths(text);
        return (widths.Length + quiet * 2) / (double)height;
    }
}
