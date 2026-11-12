artifacts_path=$1
base_directory=$2
php_executable=$3

# If the "$base_directory" starts with a "~", replace it with the path to the home directory.
if [[ "$base_directory" =~ ^~ ]]; then
    base_directory="$HOME${base_directory:1}"
fi

releases_directory="$base_directory/releases"
current_directory_path="$base_directory/current"
lock_directory_path="$base_directory/deployment-currently-running"

# If this project has an existing deployment done by Deployer, then we change our defaults to match
# those of Deployer. This way we don't have to make any changes when migrating to this script.
if [[ -d "$base_directory/shared/storage" ]] && [[ -f "$base_directory/shared/.env" ]]; then
    real_storage_directory_path="$base_directory/shared/storage"
    real_env_file_path="$base_directory/shared/.env"
else
    real_storage_directory_path="$base_directory/storage"
    real_env_file_path="$base_directory/.env"
fi

is_first_deployment=$([[ -h "$current_directory_path" ]] && echo false || echo true)
has_created_lock_directory=false
release_directory_created=false
release_activated=false
use_datetime_release_directory_name=false

# By default we use an incrementing id for release directory names. If the existing release directory
# has a datetime name, then we also use a datetime name. This keeps release directory names consistent
# when migrating from Laravel Envoyer.
if [[ -h "$current_directory_path" ]] && [[ "$(realpath "$current_directory_path")" =~ /20[0-9]{12}$ ]]; then
    use_datetime_release_directory_name=true
fi

run_hook () {
    hook_file_name=$1
    hook_parameters=("${@:2}")
    hook_entry_directory=$(pwd)

    # Run the hook, and pass down every argument except the first one (the first one is the name of the hook).
    tar -xf "$artifacts_path" ".github/deployment/hooks/$hook_file_name" -O | bash -se -- "$php_executable" "${hook_parameters[@]}"

    # Make sure the hook didn't change the directory.
    cd "$hook_entry_directory" || exit 1
}

on_exit() {
    script_status_code=$?

    if [[ -f "$artifacts_path" ]]; then
        echo "Deleting downloaded artifacts."

        rm "$artifacts_path"
    fi

    if [[ "$release_directory_created" == true && "$release_activated" == false ]]; then
        echo "Deleting new but unactivated release directory \"$new_release_directory\"."

        rm -rf "$new_release_directory"
    fi

    if [[ "$release_activated" == true ]] && [[ "$script_status_code" -ne 0 ]]; then
        echo "::warning::Warning: the new release has been activated!"
    fi

    if [[ "$has_created_lock_directory" == true ]]; then
        rmdir "$lock_directory_path"
    fi

    # Exit this trap with the original status code.
    exit "$script_status_code"
}
# This "trap" command will call the "on_exit" function when we exit this script.
trap on_exit INT EXIT TERM

mkdir -p "$releases_directory"

# Here we check if the "$releases_directory" is set correctly. Later on in the script we delete old
# release directories. We don't want to risk deleting something important.
#
# Most deployment scripts, including this one, use numeric names for release directories. If any
# directory inside "$releases_directory" does not have a numeric name, we are probably in the wrong
# place.
for release_directory_path in "$releases_directory/"*/ ; do
    if [[ -e "$release_directory_path" ]] && ! [[ $release_directory_path =~ /[0-9]+/$ ]] ; then
       echo "::error::The name of existing release directory \"$release_directory_path\" is not fully numeric, this should never happen."

       exit 1
    fi
done

if [[ -d "$lock_directory_path" ]]; then
    echo "::error::The directory \"$lock_directory_path\" exists, this means another deployment is currently running."

    exit 1
fi

if [[ ! -x "$(command -v "$php_executable")" ]]; then
    echo "::error::The PHP executable is set to \"$php_executable\", but that file either does not exist, or is not executable."

    exit 1
elif [[ "$php_executable" != "php" ]]; then
    echo "Using \"$php_executable\" to run PHP."
fi

# Create a lock file to ensure we can't run multiple deployments at the same time. (https://mywiki.wooledge.org/BashFAQ/045)
mkdir "$lock_directory_path"

has_created_lock_directory=true

if [[ "$use_datetime_release_directory_name" == true ]]; then
    new_release_directory="$releases_directory/$(date +"%Y%m%d%H%M%S")"
else
    current_release_id=$(ls "$releases_directory" | sort --numeric-sort | tail -n1) || 0;

    new_release_directory="$releases_directory/$((current_release_id + 1))"
fi

echo "Creating directory \"$new_release_directory\" for the new release."

mkdir "$new_release_directory"

release_directory_created=true

echo "Creating a symlink to the storage directory."

if [[ ! -d "$real_storage_directory_path" ]]; then
    mkdir -p "$real_storage_directory_path/"{app/public,framework/{cache/data,sessions,testing,views},logs};
fi

# Ensure exports and imports directories exist with proper permissions
if [[ ! -d "$real_storage_directory_path/app/exports" ]]; then
    mkdir -p "$real_storage_directory_path/app/exports";
    echo "Created exports directory: $real_storage_directory_path/app/exports"
fi

if [[ ! -d "$real_storage_directory_path/app/imports" ]]; then
    mkdir -p "$real_storage_directory_path/app/imports";
    echo "Created imports directory: $real_storage_directory_path/app/imports"
fi

ln -nsfr "$real_storage_directory_path" "$new_release_directory/storage"

if [[ ! -s "$real_env_file_path" ]]; then
    touch "$real_env_file_path"

    echo "::error::Your \"$real_env_file_path\" file is empty. Run the deployment again after you've filled it in."

    exit 1
fi

echo "Creating a symlink to the .env file."

ln -nsfr "$real_env_file_path" "$new_release_directory/.env"

echo "Extracting deployment artifacts."

cd "$new_release_directory" || exit 1

tar --extract --file="$artifacts_path"

if ! [[ $("$php_executable" artisan tinker --help) =~ "--execute" ]]; then
    echo "::error::Laravel Tinker is not installed, or you are using an outdated version. Laravel Tinker version ^2.0 is required."

    exit 1
fi

run_hook "set-file-permissions.sh" "$new_release_directory"

run_hook "before-activation.sh"

if [[ -h "$current_directory_path" ]]; then
    previous_release_directory_path=$(realpath "$current_directory_path")
fi

echo "Activating the new release."

# We symlink our new release to the "current" directory. This activates the new release.
ln -nsfr "$new_release_directory" "$current_directory_path"

release_activated=true

if [[ "$is_first_deployment" == false ]]; then
    run_hook "flush-opcache.sh" "$current_directory_path" "$previous_release_directory_path"
fi

run_hook "after-activation.sh"

echo "previous $previous_release_directory_path"
echo "current $current_directory_path"

# attempt to maintain the uploads directory before deleting the old release directory
cp -r "$previous_release_directory_path/public/uploads" "$current_directory_path/public/"

# update permission after copying the directory
chmod -R 777 "$current_directory_path/public/uploads/"

# Keep only the 5 newest release directories.
for old_release_directory in $(ls "$releases_directory" | sort --numeric-sort --reverse | tail -n+6) ; do
    old_release_path="${releases_directory:?}/$old_release_directory"
    echo "Deleting old release directory \"$old_release_path\"."

    # Fix permissions for .well-known directories (used for SSL certificate validation)
    # This prevents "Permission denied" errors when deleting old releases
    echo "Fixing permissions for restricted directories in old release."
    
    # Fix .well-known directories recursively
    if [[ -d "$old_release_path/public/.well-known" ]]; then
        chmod -R 755 "$old_release_path/public/.well-known" 2>/dev/null || true
        # Also fix files inside
        find "$old_release_path/public/.well-known" -type f -exec chmod 644 {} \; 2>/dev/null || true
        find "$old_release_path/public/.well-known" -type d -exec chmod 755 {} \; 2>/dev/null || true
    fi

    # Find and fix all .well-known directories in the release
    find "$old_release_path" -type d -name ".well-known" 2>/dev/null | while read -r well_known_dir; do
        chmod -R 755 "$well_known_dir" 2>/dev/null || true
        find "$well_known_dir" -type f -exec chmod 644 {} \; 2>/dev/null || true
        find "$well_known_dir" -type d -exec chmod 755 {} \; 2>/dev/null || true
    done

    # Fix permissions for the entire release directory to ensure we can delete it
    chmod -R u+w "$old_release_path" 2>/dev/null || true

    # Delete the old release directory
    if rm -rf "$old_release_path" 2>/dev/null; then
        echo "Successfully deleted old release directory \"$old_release_path\"."
    else
        # If deletion fails, try with more aggressive permission fixes
        echo "First deletion attempt failed. Trying more aggressive permission fixes..."
        
        # Try to fix ownership if possible (may require sudo, but we try without first)
        chown -R "$(whoami)" "$old_release_path" 2>/dev/null || true
        chmod -R 777 "$old_release_path" 2>/dev/null || true
        
        # Try deletion again
        if rm -rf "$old_release_path" 2>/dev/null; then
            echo "Successfully deleted old release directory after permission fix."
        else
            # Last resort: log warning but don't fail deployment
            echo "::warning::Failed to delete $old_release_path after multiple attempts."
            echo "::warning::You may need to manually remove it with: sudo rm -rf $old_release_path"
            # Try one final time
            rm -rf "$old_release_path" 2>/dev/null || true
        fi
    fi
done
