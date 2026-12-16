using System;
using System.IO;
using System.Runtime.CompilerServices;

namespace NE.Test.Standard.UI.Shared;

/// <summary>Locates the slice root from a test's own source path; linked into every test project that reads a file of the tree.</summary>
internal static class RepositoryPaths
{
    private static string? _root;

    /// <summary>Walks up from the caller's source file until <c>src/Directory.Build.props</c> is found, caching the result per test assembly.</summary>
    public static string Root([CallerFilePath] string sourceFilePath = "")
    {
        if (_root is not null)
            return _root;

        DirectoryInfo? directory = new(Path.GetDirectoryName(sourceFilePath)!);

        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "src", "Directory.Build.props")))
            directory = directory.Parent;

        return _root = directory?.FullName ?? throw new InvalidOperationException("Could not locate the slice root (src/Directory.Build.props) from the test's source path.");
    }

    /// <summary>A file of the core web client's <c>Client/tests</c>, where the corpora both ports of a core algorithm read are kept.</summary>
    public static string SharedFile(string name, [CallerFilePath] string sourceFilePath = "")
        => Path.Combine(Root(sourceFilePath), "src", "Platforms", "Web", "NE.Standard.UI.Web", "Client", "tests", name);
}
