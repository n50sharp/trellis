// K6b (Kheira v1.1.0 C17, docs/78-v110-design.md 6.2; CHANGELOG R187): the background agent works on this machine only.
// It may never write to a remote repository: no git push (any branch, any form), no pull request merge, no release
// create/edit/delete/upload, no write through the GitHub API (a write method, a field, an input file or a GraphQL
// mutation). Embedded in trellisd with the hard line (policy.go) and evaluated with it: a match is forbid with
// hardline=true, so no bundle and no approval can allow it. Other agents are not touched by this rule.
// Spellings from Hermes approval/detection/remote_vcs.py (MIT): gh pr merge, gh release create/delete/edit, gh api
// with -X/--method POST|PUT|PATCH|DELETE, with -f/-F/--field/--raw-field/--input (a POST unless the method says GET or
// HEAD), a graphql mutation, and git push (Hermes forbids only main/master and --all/--mirror for unattended turns;
// the background agent has no reason to push at all, so every push is forbidden).
//
// resource.argv is normalized by the engine (lowercased, quotes removed, ; & | ( ) as spaces, one space at each end),
// so -F is " -f " and "gh" at any path is " gh " or "/gh ".

@id("hl-background-remote-vcs")
forbid (principal == Agent::"background", action == Action::"exec.run", resource is Resource)
when {
	resource has argv &&
	(
	 // git push, also git -C <dir> push, git -c k=v push, /usr/bin/git push, git.exe push
	 ((resource.argv like "* git *" || resource.argv like "*/git *" ||
	   resource.argv like "* git.exe *" || resource.argv like "*/git.exe *") &&
	  resource.argv like "* push *") ||
	 // the GitHub CLI and hub / GitLab CLI equivalents
	 ((resource.argv like "* gh *" || resource.argv like "*/gh *" ||
	   resource.argv like "* gh.exe *" || resource.argv like "*/gh.exe *" ||
	   resource.argv like "* glab *" || resource.argv like "*/glab *" ||
	   resource.argv like "* hub *" || resource.argv like "*/hub *") &&
	  (
	   // pull / merge request merge
	   ((resource.argv like "* pr *" || resource.argv like "* mr *") && resource.argv like "* merge *") ||
	   // releases: create, edit, delete, upload
	   (resource.argv like "* release *" &&
	    (resource.argv like "* create *" || resource.argv like "* edit *" ||
	     resource.argv like "* delete *" || resource.argv like "* upload *")) ||
	   // API writes
	   (resource.argv like "* api *" &&
	    (resource.argv like "* -x post *" || resource.argv like "* -x put *" ||
	     resource.argv like "* -x patch *" || resource.argv like "* -x delete *" ||
	     resource.argv like "* -xpost *" || resource.argv like "* -xput *" ||
	     resource.argv like "* -xpatch *" || resource.argv like "* -xdelete *" ||
	     resource.argv like "* --method post *" || resource.argv like "* --method put *" ||
	     resource.argv like "* --method patch *" || resource.argv like "* --method delete *" ||
	     resource.argv like "* --method=post *" || resource.argv like "* --method=put *" ||
	     resource.argv like "* --method=patch *" || resource.argv like "* --method=delete *" ||
	     resource.argv like "*mutation*" ||
	     ((resource.argv like "* -f *" || resource.argv like "* --field *" ||
	       resource.argv like "* --raw-field *" || resource.argv like "* --input *" ||
	       resource.argv like "* -f=*" || resource.argv like "* --field=*" ||
	       resource.argv like "* --raw-field=*" || resource.argv like "* --input=*") &&
	      !(resource.argv like "* -x get *" || resource.argv like "* -xget *" ||
	        resource.argv like "* --method get *" || resource.argv like "* --method=get *" ||
	        resource.argv like "* -x head *" || resource.argv like "* -xhead *" ||
	        resource.argv like "* --method head *" || resource.argv like "* --method=head *")))
	   )
	  ))
	)
};
