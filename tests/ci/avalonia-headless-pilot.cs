#:property PublishAot=false
#:package Avalonia.Headless@12.2.2
#:package Avalonia.Themes.Fluent@12.2.2

using System.Diagnostics;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Data;
using Avalonia.Headless;
using Avalonia.Themes.Fluent;
using Avalonia.Threading;

var clock = Stopwatch.StartNew();
var path = args.Contains("--broken-binding") ? "MissingTitle" : nameof(Draft.Title);
AppBuilder.Configure<PilotApplication>()
    .UseHeadless(new AvaloniaHeadlessPlatformOptions())
    .SetupWithoutStarting();

var model = new Draft();
var title = new TextBox();
using var binding = title.Bind(TextBox.TextProperty, new Binding(path) { Mode = BindingMode.TwoWay });
var window = new Window { Width = 360, Height = 160, Content = title, DataContext = model };
try
{
    window.Show();
    Dispatcher.UIThread.RunJobs();
    if (title.Text != model.Title)
    {
        Console.Error.WriteLine("Draft title binding did not populate the editor.");
        return 2;
    }

    if (title.Bounds.Width <= 0 || title.Bounds.Height <= 0 || !title.Focus())
    {
        Console.Error.WriteLine("The title editor did not receive layout and keyboard focus.");
        return 1;
    }

    title.CaretIndex = model.Title.Length;
    window.KeyTextInput(" revised");
    Dispatcher.UIThread.RunJobs();
    if (title.Text != "Draft revised" || model.Title != "Draft revised")
    {
        Console.Error.WriteLine("Keyboard input did not update the bound draft title.");
        return 1;
    }

    Console.WriteLine($"Headless layout, binding and keyboard input passed in {clock.ElapsedMilliseconds} ms.");
    return 0;
}
finally
{
    window.Close();
}

public sealed class PilotApplication : Application
{
    public override void Initialize() => Styles.Add(new FluentTheme());
}

public sealed class Draft
{
    public string Title { get; set; } = "Draft";
}
