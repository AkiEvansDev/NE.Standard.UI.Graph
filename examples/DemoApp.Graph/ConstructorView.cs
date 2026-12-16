namespace DemoApp.Graph;

/// <summary>
/// Standalone component showcase for <see cref="ProductionGraphComponent"/> in <see cref="UIProductionMode.Constructor"/> mode,
/// rendered through <c>Page(...)</c> so the header exposes the live C# source flyout.
/// </summary>
internal sealed class ConstructorView : GraphDemoView, IUIViewDefinition
{
    private const double CanvasHeight = 24;

    public static string ViewKey => "graph.constructor";

    protected override string Route => ConstructorRoute;

    protected override string Header => "planner.page.constructor";

    protected override UIResponsive<UILayoutLength>? PageHeight => null;

    protected override string Description => "planner.page.constructor.description";

    protected override DemoPage CreatePage()
        => Page(new ContainerComponent()
            .SetHeight(UILayoutLength.Fill())
            .SetRow(1, UIGridUnit.Auto())
            .AddRow(UIGridUnit.Star(min: CanvasHeight * 16))
            .AddRow(UIGridUnit.Auto())
            .AddChild(new WrapPanelComponent()
                .SetSpacing(16)
                .SetLineSpacing(8)
                .SetDefaults<SelectComponent>(static c => c
                    .SetTitlePlacement(UIInputTitlePlacement.Inside)
                    .SetAppearance(UIInputAppearance.Filled)
                    .SetWidth(UIResponsive<UILayoutLength>.Create(UILayoutLength.Fill(), sm: UILayoutLength.Absolute(220)))
                    .SetVerticalAlignment(UIAlignment.Center)
                )
                .SetDefaults<SwitchComponent>(static c => c.SetVerticalAlignment(UIAlignment.Center))
                .AddChildren(
                    new SelectComponent()
                        .SetTitle("planner.graph.layers")
                        .SetOptions([
                            new OptionItem { Id = nameof(UIGraphDirection.LeftToRight), Title = "planner.graph.left-to-right" },
                            new OptionItem { Id = nameof(UIGraphDirection.TopToBottom), Title = "planner.graph.top-to-bottom" }
                        ])
                        .BindValue<ConstructorController>(static c => c.Direction),
                    new SwitchComponent()
                        .SetTitle("planner.graph.read-only")
                        .BindValue<ConstructorController>(static c => c.ReadOnly),
                    UIButtons.Primary("planner.constructor.apply")
                        .SetSize(UISize.Small)
                        .SetSubmitFormId(ConstructorController.CanvasForm)
                        .OnClick(nameof(ConstructorController.Save))
                        .SetVerticalAlignment(UIAlignment.Center),
                    UIButtons.Ghost("planner.constructor.reset")
                        .SetSize(UISize.Small)
                        .OnClick(nameof(ConstructorController.ResetCatalogue))
                        .SetVerticalAlignment(UIAlignment.Center)
                )
                .SetMargin(UIThickness.All(0, 0, 0, 12))
                .SetPlacement(1, 1, 24, 1)
            )
            .AddChild(new ProductionGraphComponent(ConstructorController.CanvasId)
                .SetMode(UIProductionMode.Constructor)
                .BindItems<ConstructorController>(static c => c.Catalogue)
                .SetSheetName("planner.constructor.sheet")
                .SetCanvasHeight(CanvasHeight)
                .SetHeight(UILayoutLength.Fill())
                .SetShowMinimap(true)
                .SetZoomRange(0.1, 2.5)
                .SetNodeActionBar()
                .SetFormId(ConstructorController.CanvasForm)
                .BindValue<ConstructorController>(static c => c.Document, mode: UIBindingMode.OnSubmit)
                .BindDirection<ConstructorController>(static c => c.Direction)
                .BindIsReadOnly<ConstructorController>(static c => c.ReadOnly)
                .OnSave(nameof(ConstructorController.Save))
                .SetPlacement(1, 2, 24, 1)
            )
            .AddChild(UIText.Caption()
                .Muted()
                .BindTitle<ConstructorController>(static c => c.Status)
                .SetTitleWrap(true)
                .SetMargin(UIThickness.All(0, 8, 0, 0))
                .SetPlacement(1, 3, 24, 1)
            )
        );
}
