using System;
namespace DotBlaze
{
    public class DotBlazePage<T>
    {
        public T Model { get; set; } = default!;
        public string Route(string name, object? values = null) => name;
    }
    public static class Url { public static string Route(string name) => name; }
    public static class Route
    {
        public static RouteDefinition Get<T>(string path) => new();
        public static RouteGroupBuilder Name(string name) => new();
        public static void Resource<T>(string path) { }
    }
    public class RouteDefinition
    {
        public RouteDefinition Name(string name) => this;
        public RouteDefinition Middleware(string name) => this;
    }
    public class RouteGroupBuilder
    {
        public RouteGroupBuilder Name(string name) => this;
        public void Group(Action action) { }
    }
}
namespace Demo
{
    public class ResourceBase { public void Index() { } }
    public class ResourceController : ResourceBase
    {
        public void Show() { }
        private void Destroy() { }
        public static void Create() { }
    }
    public class Other { public Other Name(string value) => this; public static string Route(string name) => name; }
    public static class Routes
    {
        public static void Register()
        {
            const string Edit = "users." + "edit";
            DotBlaze.Route.Get<ResourceController>("/users").Name("users.index").Middleware("auth");
            DotBlaze.Route.Get<ResourceController>("/edit").Name(Edit);
            DotBlaze.Route.Get<ResourceController>("/renamed").Name("old").Name("new");
            DotBlaze.Route.Name("admin.").Name("staff.").Group(() => {
                DotBlaze.Route.Name("reports.").Group(() => {
                    DotBlaze.Route.Get<ResourceController>("/reports").Name("index");
                });
                DotBlaze.Route.Resource<ResourceController>("/posts");
            });
            var dynamicPrefix = DateTime.Now.ToString();
            DotBlaze.Route.Name(dynamicPrefix).Group(() => DotBlaze.Route.Get<ResourceController>("/unknown").Name("unknown"));
            var builder = DotBlaze.Route.Name("indirect.");
            builder.Group(() => DotBlaze.Route.Get<ResourceController>("/stored").Name("stored"));
            new Other().Name("not-a-route");
            // DotBlaze.Route.Get<ResourceController>("/comment").Name("comment");
            var text = "DotBlaze.Route.Get<ResourceController>(\"/string\").Name(\"string\")";
        }
    }
}
