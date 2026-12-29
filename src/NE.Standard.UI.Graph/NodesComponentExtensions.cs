using System;
using System.Collections.Generic;
using NE.Standard.UI.Abstractions.Interaction;
using NE.Standard.UI.Authoring.Components;

namespace NE.Standard.UI.Graph;

public static class NodesComponentExtensions
{
    private static readonly KeyValuePair<string, UIActionArgument>[] RunOffered = [UIGraphArguments.Reason("reason")];

    private static readonly KeyValuePair<string, UIActionArgument>[] ImageUploadOffered =
    [
        UIGraphArguments.Node("node"),
        UIGraphArguments.Pin("pin"),
        UIGraphArguments.Selection("selection"),
        UIGraphArguments.FileName("fileName")
    ];

    /// <summary>
    /// Runs <paramref name="command"/> when a file chosen on a picture pin is uploaded, passing the node, pin, selection and file
    /// name (see <see cref="UIGraphArguments"/>).
    /// </summary>
    /// <remarks>
    /// The pin shows nothing until the command replies with a <see cref="SetNodeValueEffect"/> carrying the stored address; storage
    /// itself is the application's responsibility.
    /// </remarks>
    public static T OnImageUpload<T>(this T canvas, string command)
        where T : NodesComponent<T>, IUIComponentDefinition
        => canvas.OnImageUpload(command, []);

    /// <inheritdoc cref="OnImageUpload{T}(T, string)"/>
    public static T OnImageUpload<T>(this T canvas, string command, params KeyValuePair<string, UIActionArgument>[] arguments)
        where T : NodesComponent<T>, IUIComponentDefinition
    {
        ArgumentNullException.ThrowIfNull(canvas);
        return canvas.On(GraphEvents.ImageUpload, command, UIAction.WithOffered(arguments, ImageUploadOffered));
    }

    /// <summary>
    /// Runs <paramref name="command"/> when a file chosen on a picture pin is uploaded, appending literal argument values after the
    /// offered <c>node</c>, <c>pin</c>, <c>selection</c> and <c>fileName</c> arguments.
    /// </summary>
    public static T OnImageUploadLiteral<T>(this T canvas, string command, params KeyValuePair<string, object?>[] arguments)
        where T : NodesComponent<T>, IUIComponentDefinition
        => canvas.OnImageUpload(command, UIActionArgument.Literals(arguments));

    /// <summary>
    /// Runs <paramref name="command"/> when the run panel's Run or Run all is pressed, passing the run reason
    /// (<see cref="UIGraphArguments.RunReason"/> or <see cref="UIGraphArguments.RunAllReason"/>) after an editable canvas commits its
    /// own document.
    /// </summary>
    public static T OnRun<T>(this T canvas, string command)
        where T : NodesComponent<T>, IUIComponentDefinition
        => canvas.OnRun(command, []);

    /// <inheritdoc cref="OnRun{T}(T, string)"/>
    public static T OnRun<T>(this T canvas, string command, params KeyValuePair<string, UIActionArgument>[] arguments)
        where T : NodesComponent<T>, IUIComponentDefinition
    {
        ArgumentNullException.ThrowIfNull(canvas);
        return canvas.On(GraphEvents.Run, command, UIAction.WithOffered(arguments, RunOffered));
    }

    /// <summary>
    /// Runs <paramref name="command"/> when the run panel's Run or Run all is pressed, appending literal argument values after the
    /// offered <c>reason</c> argument.
    /// </summary>
    public static T OnRunLiteral<T>(this T canvas, string command, params KeyValuePair<string, object?>[] arguments)
        where T : NodesComponent<T>, IUIComponentDefinition
        => canvas.OnRun(command, UIActionArgument.Literals(arguments));

    /// <summary>
    /// Runs <paramref name="command"/> when the run panel's Stop is pressed, a run being on — <c>UINodeRuns.Stop()</c> in it.
    /// </summary>
    public static T OnStop<T>(this T canvas, string command)
        where T : NodesComponent<T>, IUIComponentDefinition
    {
        ArgumentNullException.ThrowIfNull(canvas);
        return canvas.On(GraphEvents.RunStop, command);
    }

    /// <inheritdoc cref="OnStop{T}(T, string)"/>
    public static T OnStop<T>(this T canvas, string command, params KeyValuePair<string, UIActionArgument>[] arguments)
        where T : NodesComponent<T>, IUIComponentDefinition
    {
        ArgumentNullException.ThrowIfNull(canvas);
        return canvas.On(GraphEvents.RunStop, command, arguments);
    }

    /// <summary>
    /// Runs <paramref name="command"/> when the run panel's Stop is pressed, a run being on, with literal argument values.
    /// </summary>
    public static T OnStopLiteral<T>(this T canvas, string command, params KeyValuePair<string, object?>[] arguments)
        where T : NodesComponent<T>, IUIComponentDefinition
    {
        ArgumentNullException.ThrowIfNull(canvas);
        return canvas.OnLiteral(GraphEvents.RunStop, command, arguments);
    }
}
